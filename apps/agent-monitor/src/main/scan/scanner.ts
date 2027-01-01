import { open, readFile, type FileHandle } from 'node:fs/promises'
import { zstdDecompressSync } from 'node:zlib'
import type pg from 'pg'
import { ensureDetailEnabledAt } from '../ingest/detail'
import { addStats, emptyStats, ingestBatch, type IngestStats } from '../ingest/ingest'
import type { ScanMode, ScanProgress, ScanSummary } from '../../shared/scan'
import { SOURCE_ANTIGRAVITY } from '../../shared/sources'
import type { ParsedLine } from '../parser/transcript'
import { getIdentity } from '../identity'
import { shouldMaskForHost } from '../privacy/host'
import { maskText, type Masker } from '../privacy/mask'
import { getSetting, setSetting, SETTING_KEYS } from '../settings'
import { claudeAdapter } from '../sources/claude'
import type { SourceAdapter, SourceFile, SourceRoot } from '../sources/types'

export type { ScanMode, ScanProgress, ScanSummary }

export interface ScanOptions {
  onProgress?: (p: ScanProgress) => void
  /** 一次讀取的位元組數 */
  chunkBytes?: number
  /** 是否在寫入前遮罩敏感資料；未指定時依資料庫連線主機判定（本機不遮罩、共用庫遮罩） */
  mask?: boolean
  /** 只掃描指定的來源（來源代碼）；省略代表全部 */
  sources?: string[]
}

interface ScanState {
  size_bytes: string
  byte_offset: string
  mtime_ms: string | null
}

const DEFAULT_CHUNK = 4 * 1024 * 1024
const MAX_CHUNK = 128 * 1024 * 1024
const NEWLINE = 0x0a

/** 找出檔案中最後一個換行之後的位置（沒有換行則為 0）；用於建立基準線時避免切在一行的中間 */
async function offsetAfterLastNewline(fh: FileHandle, size: number): Promise<number> {
  const block = 64 * 1024
  let end = size
  const buf = Buffer.alloc(block)
  while (end > 0) {
    const start = Math.max(0, end - block)
    const { bytesRead } = await fh.read(buf, 0, end - start, start)
    const idx = buf.subarray(0, bytesRead).lastIndexOf(NEWLINE)
    if (idx >= 0) return start + idx + 1
    end = start
  }
  return 0
}

/** scan_state 的身分與來源參數（hostname、os_user、source） */
function idParams(source: string): [string, string, string] {
  const id = getIdentity()
  return [id.hostname, id.osUser, source]
}

/** 各來源各自的「已建立基準線」旗標；Claude 沿用原本的鍵 */
function baselineKey(source: string): string {
  return source === claudeAdapter.id ? SETTING_KEYS.baselineDoneAt : `${SETTING_KEYS.baselineDoneAt}.${source}`
}

/** 變動判斷值；NaN 代表「不記錄」，下次掃描一定重讀 */
const stampOf = (file: SourceFile): number | null => {
  const v = file.stamp ?? file.mtimeMs
  return Number.isNaN(v) ? null : v
}

async function saveState(
  pool: pg.Pool | pg.PoolClient,
  source: string,
  file: SourceFile,
  offset: number
): Promise<void> {
  await pool.query(
    `INSERT INTO scan_state (hostname, os_user, source, file_path, size_bytes, byte_offset, mtime_ms, last_scan_at, last_error)
     VALUES ($5, $6, $7, $1, $2, $3, $4, now(), NULL)
     ON CONFLICT (hostname, os_user, file_path) DO UPDATE SET
       size_bytes = excluded.size_bytes, byte_offset = excluded.byte_offset,
       mtime_ms = excluded.mtime_ms, last_scan_at = now(), last_error = NULL`,
    [file.filePath, file.size, offset, stampOf(file), ...idParams(source)]
  )
}

async function saveError(pool: pg.Pool, source: string, file: SourceFile, message: string): Promise<void> {
  await pool.query(
    `INSERT INTO scan_state (hostname, os_user, source, file_path, last_scan_at, last_error) VALUES ($3, $4, $5, $1, now(), $2)
     ON CONFLICT (hostname, os_user, file_path) DO UPDATE SET last_scan_at = now(), last_error = excluded.last_error`,
    [file.filePath, message, ...idParams(source)]
  )
}

/** 從 startOffset 讀到檔尾，只處理完整的行；每個區塊在同一個交易內寫入資料與進度 */
async function readAndIngest(
  pool: pg.Pool,
  adapter: SourceAdapter,
  file: SourceFile,
  startOffset: number,
  chunkBytes: number,
  mask: Masker | undefined
): Promise<{ offset: number; stats: IngestStats }> {
  let offset = startOffset
  let stats = emptyStats()
  const fh = await open(file.filePath, 'r')
  try {
    // 以開檔當下的大小為準，避免追不上持續寫入的檔案
    const { size } = await fh.stat()
    let chunk = chunkBytes
    while (offset < size) {
      const len = Math.min(chunk, size - offset)
      const buf = Buffer.alloc(len)
      const { bytesRead } = await fh.read(buf, 0, len, offset)
      if (bytesRead === 0) break
      const nl = buf.subarray(0, bytesRead).lastIndexOf(NEWLINE)
      if (nl < 0) {
        if (offset + bytesRead >= size) break // 檔尾是尚未寫完的一行，等下次
        if (chunk >= MAX_CHUNK) throw new Error('單一行超過大小上限')
        chunk *= 2 // 一行比區塊長，擴大區塊重讀
        continue
      }
      chunk = chunkBytes
      const text = buf.subarray(0, nl + 1).toString('utf8')
      const events: ParsedLine[] = text.split('\n').map((l) => adapter.parseLine!(l))

      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const s = await ingestBatch(client, { folderKey: file.groupKey, subagentFile: file.subagent, source: adapter.id, mask }, events)
        offset += nl + 1
        await saveState(client, adapter.id, file, offset)
        await client.query('COMMIT')
        stats = addStats(stats, s)
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {})
        throw e
      } finally {
        client.release()
      }
    }
  } finally {
    await fh.close()
  }
  return { offset, stats }
}

/**
 * file 模式：整個檔案讀入（.zst 先解壓）後交給 adapter 解析，再在同一個交易內寫入資料與進度。
 * startOffset 之前的行只用來還原狀態；檔尾尚未寫完的一行不處理（下次掃描再讀）。
 */
async function readWholeAndIngest(
  pool: pg.Pool,
  adapter: SourceAdapter,
  file: SourceFile,
  startOffset: number,
  mask: Masker | undefined
): Promise<{ offset: number; stats: IngestStats; incomplete?: boolean }> {
  const compressed = file.filePath.endsWith('.zst')
  let buf = await readFile(file.filePath)
  let offset: number
  if (compressed) {
    buf = zstdDecompressSync(buf)
    offset = file.size // 壓縮檔不會再變動，記錄原檔大小即可
  } else {
    const end = buf.lastIndexOf(NEWLINE) + 1
    buf = buf.subarray(0, end)
    offset = end
  }
  const emitFrom = compressed ? 0 : startOffset
  const parsed = adapter.parseFile!(buf, file, emitFrom)

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const stats = await ingestBatch(
      client,
      { folderKey: parsed.groupKey ?? (file.groupKey || '(unknown)'), subagentFile: file.subagent, source: adapter.id, mask },
      parsed.events
    )
    await saveState(client, adapter.id, parsed.incomplete ? { ...file, stamp: Number.NaN } : file, offset)
    await client.query('COMMIT')
    return { offset, stats, incomplete: parsed.incomplete }
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

async function loadStates(pool: pg.Pool): Promise<Map<string, ScanState>> {
  const id = getIdentity()
  const r = await pool.query(
    'SELECT file_path, size_bytes, byte_offset, mtime_ms FROM scan_state WHERE hostname = $1 AND os_user = $2',
    [id.hostname, id.osUser]
  )
  return new Map(r.rows.map((x) => [x.file_path as string, x as ScanState]))
}

/**
 * 寫入前要不要遮罩：本機資料庫（連線主機 localhost／127.0.0.1／::1）保留原文，共用資料庫寫入前遮罩。
 * override 可明確指定（測試或強制遮罩用）。
 */
export function maskerFor(host: string | undefined, override?: boolean): Masker | undefined {
  return (override ?? shouldMaskForHost(host)) ? maskText : undefined
}

/**
 * 掃描所有來源。roots 為字串時視為 Claude 的 projects 目錄。
 * - incremental：定時掃描。每個來源第一次執行時，既有檔案只建立基準線（不匯入歷史）；之後只讀新增的內容，
 *   新出現的檔案則從頭匯入。
 * - import：使用者手動回補。從頭讀取所有檔案；重複執行不會產生重複資料。
 */
export async function runScan(
  pool: pg.Pool,
  roots: string | SourceRoot[],
  mode: ScanMode,
  opts: ScanOptions = {}
): Promise<ScanSummary> {
  const startedMs = Date.now()
  const chunkBytes = opts.chunkBytes ?? DEFAULT_CHUNK
  const mask = maskerFor(pool.options.host, opts.mask)
  const allRoots: SourceRoot[] = typeof roots === 'string' ? [{ adapter: claudeAdapter, root: roots }] : roots
  const sourceRoots = opts.sources ? allRoots.filter((r) => opts.sources!.includes(r.adapter.id)) : allRoots

  // 指令與參數：記下啟用時間點（之前的一律不寫），並清除超過保存期限的
  await ensureDetailEnabledAt(pool, getIdentity())
  await pool.query('SELECT purge_tool_call_detail()')

  // 舊版 AgentMonitor 仍可能把 Antigravity 紀錄寫成 gemini：掃描 Antigravity 前先把本人的資料改歸屬
  if (sourceRoots.some((r) => r.adapter.id === SOURCE_ANTIGRAVITY)) {
    const id = getIdentity()
    await pool.query('SELECT reclassify_antigravity($1, $2)', [id.hostname, id.osUser])
  }

  const plan: { adapter: SourceAdapter; files: SourceFile[]; baseline: boolean }[] = []
  const seen = new Set<string>() // 同一來源有多個 root 且彼此涵蓋時，同一個檔案只處理一次
  for (const { adapter, root } of sourceRoots) {
    const baselineDone = (await getSetting(pool, baselineKey(adapter.id))) !== undefined
    const files = (await adapter.discover(root)).filter((f) => !seen.has(f.filePath) && seen.add(f.filePath))
    plan.push({ adapter, files, baseline: mode === 'incremental' && !baselineDone })
  }
  const filesTotal = plan.reduce((n, p) => n + p.files.length, 0)
  const states = await loadStates(pool)

  const summary: ScanSummary = {
    mode,
    baseline: plan.some((p) => p.baseline),
    filesTotal,
    filesWithNewData: 0,
    filesUnchanged: 0,
    filesBaselined: 0,
    filesFailed: 0,
    errors: [],
    stats: emptyStats(),
    startedAt: new Date(startedMs).toISOString(),
    durationMs: 0
  }

  let done = 0
  const progress = () => opts.onProgress?.({ mode, filesDone: ++done, filesTotal, messagesNew: summary.stats.messagesNew })

  for (const { adapter, files, baseline } of plan) {
    for (const file of files) {
      const state = states.get(file.filePath)
      try {
        if (baseline && !state) {
          // 第一次掃描：既有檔案只記錄目前位置
          if (file.filePath.endsWith('.zst')) {
            await saveState(pool, adapter.id, file, file.size)
          } else {
            const fh = await open(file.filePath, 'r')
            try {
              const { size } = await fh.stat()
              await saveState(pool, adapter.id, { ...file, size }, await offsetAfterLastNewline(fh, size))
            } finally {
              await fh.close()
            }
          }
          summary.filesBaselined++
        } else {
          let start = 0
          if (mode === 'incremental' && state) {
            const sameSize = Number(state.size_bytes) === file.size
            const sameMtime = state.mtime_ms !== null && Number(state.mtime_ms) === stampOf(file)
            if (sameSize && sameMtime) {
              summary.filesUnchanged++
              progress()
              continue
            }
            // 檔案變小代表被改寫過，從頭重讀（寫入是冪等的）
            start = file.size < Number(state.byte_offset) ? 0 : Number(state.byte_offset)
          }
          const r: { offset: number; stats: IngestStats; incomplete?: boolean } =
            adapter.readMode === 'lines'
              ? await readAndIngest(pool, adapter, file, start, chunkBytes, mask)
              : await readWholeAndIngest(pool, adapter, file, start, mask)
          await saveState(pool, adapter.id, r.incomplete ? { ...file, stamp: Number.NaN } : file, r.offset)
          summary.stats = addStats(summary.stats, r.stats)
          if (r.stats.assistantFragments > 0 || r.stats.messagesNew > 0 || r.offset > start) summary.filesWithNewData++
          else summary.filesUnchanged++
        }
      } catch (e) {
        const message = (e as Error).message
        summary.filesFailed++
        summary.errors.push({ file: file.filePath, message })
        await saveError(pool, adapter.id, file, message).catch(() => {})
      }
      progress()
    }
    if (baseline) await setSetting(pool, baselineKey(adapter.id), new Date().toISOString())
  }

  summary.durationMs = Date.now() - startedMs
  return summary
}

/** 同一時間只允許一個掃描；定時掃描與手動匯入共用 */
export class Scanner {
  private running: Promise<ScanSummary> | null = null
  lastSummary: ScanSummary | null = null
  lastError: string | null = null
  currentMode: ScanMode | null = null
  progress: ScanProgress | null = null

  /** getRoots 可傳入 Claude 的 projects 目錄（字串）或完整的來源清單 */
  constructor(
    private readonly getPool: () => pg.Pool,
    private readonly getRoots: () => string | SourceRoot[]
  ) {}

  get isRunning(): boolean {
    return this.running !== null
  }

  /** 定時掃描：已有掃描進行中時，直接回傳進行中的那一次 */
  runIncremental(opts?: ScanOptions): Promise<ScanSummary> {
    return this.running ?? this.start('incremental', opts)
  }

  /** 手動匯入：已有掃描進行中時拒絕，避免兩個流程同時改寫進度 */
  runImport(opts?: ScanOptions): Promise<ScanSummary> {
    if (this.running) return Promise.reject(new Error('掃描進行中，請稍後再試'))
    return this.start('import', opts)
  }

  private start(mode: ScanMode, opts?: ScanOptions): Promise<ScanSummary> {
    this.currentMode = mode
    this.progress = null
    const p = runScan(this.getPool(), this.getRoots(), mode, {
      ...opts,
      onProgress: (pr) => {
        this.progress = pr
        opts?.onProgress?.(pr)
      }
    })
      .then((s) => {
        this.lastSummary = s
        this.lastError = null
        return s
      })
      .catch((e) => {
        this.lastError = (e as Error).message
        throw e
      })
      .finally(() => {
        this.running = null
        this.currentMode = null
      })
    this.running = p
    return p
  }
}
