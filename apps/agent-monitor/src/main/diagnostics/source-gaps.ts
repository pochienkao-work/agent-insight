// 資料來源缺口偵測：告訴使用者「哪個 Agent 的哪類資料為什麼比較少」，以及能做什麼。
// 原則（AGENTS.md）：資料沒有記錄不代表使用者沒有做；只描述事實與來源限制，不修改使用者的任何設定檔（只讀取）。
import { readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SourceGap } from '../../shared/settings'

export interface SourceGapInputs {
  /** ~/.gemini/tmp（Gemini CLI）是否存在 */
  geminiCliPresent: boolean
  /** Gemini CLI 最近一次紀錄距今天數；沒有紀錄為 null */
  geminiCliIdleDays: number | null
  /** settings.json 的 telemetry.enabled：true／false／無法判斷（檔案不存在或格式不符） */
  geminiCliTelemetry: boolean | 'unknown'
  /** ~/.gemini/antigravity 或 antigravity-ide（Antigravity）是否存在 */
  antigravityPresent: boolean
  /** Codex 的 sessions 目錄是否存在、其中 rollout 檔案數 */
  codexDirPresent: boolean
  codexRolloutFiles: number
}

/** 超過幾天沒有新紀錄，就提示「近期沒有紀錄」 */
export const STALE_DAYS = 30

/** 依輸入判斷缺口（純函式，便於測試） */
export function evaluateSourceGaps(i: SourceGapInputs): SourceGap[] {
  const gaps: SourceGap[] = []
  if (i.antigravityPresent) {
    gaps.push({
      source: 'antigravity', code: 'antigravity_unverified', level: 'info',
      message: 'Antigravity 的 model 與 token 取自對話資料庫，欄位語意尚未經官方或畫面比對（未驗證）；取不到的回應費用顯示「—」。桌面程式與 CLI 沒有樣本可確認（未驗證）。',
      howTo: '沒有公開單價的模型，可由管理者在 AgentMonitorWeb 設定模型單價對應；以對應計算的費用標示「估算」，不併入合計。'
    })
  }
  if (i.geminiCliPresent) {
    if (i.geminiCliIdleDays === null || i.geminiCliIdleDays > STALE_DAYS) {
      gaps.push({
        source: 'gemini', code: 'gemini_cli_stale', level: 'info',
        message: i.geminiCliIdleDays === null
          ? 'Gemini CLI 的資料夾存在，但沒有任何對話紀錄。'
          : `Gemini CLI 已 ${i.geminiCliIdleDays} 天沒有新的對話紀錄。若你近期有使用，可能是改用了其他介面（例如 Antigravity），或紀錄功能未開啟。`
      })
    }
    if (i.geminiCliTelemetry !== true) {
      gaps.push({
        source: 'gemini', code: 'gemini_cli_no_telemetry', level: 'info',
        message: 'Gemini CLI 的本機對話紀錄只有你的提問，沒有回應、token 與工具呼叫，所以用量與行為分析的資料很少。',
        howTo: 'Gemini CLI 可在 ~/.gemini/settings.json 的 telemetry 區塊啟用遙測輸出。注意：AgentMonitor 目前尚未解析該輸出（尚無真實樣本可驗證），啟用後也不會立即補上資料；遙測可能含 Prompt 內容，啟用前請先確認公司的資安規範。'
      })
    }
  }
  if (!i.codexDirPresent) {
    gaps.push({
      source: 'codex', code: 'codex_dir_missing', level: 'attention',
      message: '找不到 Codex 的紀錄資料夾（~/.codex/sessions）。若你有使用 Codex，可能安裝在其他位置。',
      howTo: '可在設定檔的 scan.codexDir 指定資料夾。'
    })
  } else if (i.codexRolloutFiles === 0) {
    gaps.push({
      source: 'codex', code: 'codex_no_rollout', level: 'info',
      message: 'Codex 的紀錄資料夾存在，但沒有 rollout 檔案。'
    })
  }
  return gaps
}

const DAY_MS = 86_400_000

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

async function newestMtimeMs(dir: string, depth = 4): Promise<number | null> {
  let newest: number | null = null
  let entries: import('node:fs').Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const e of entries) {
    const p = join(dir, e.name)
    let t: number | null = null
    if (e.isDirectory()) t = depth > 0 ? await newestMtimeMs(p, depth - 1) : null
    else if (/^session-.*\.jsonl$/.test(e.name)) t = (await stat(p)).mtimeMs
    if (t !== null && (newest === null || t > newest)) newest = t
  }
  return newest
}

async function countRollouts(dir: string, depth = 5): Promise<number> {
  let n = 0
  try {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory()) n += depth > 0 ? await countRollouts(join(dir, e.name), depth - 1) : 0
      else if (/^rollout-.*\.jsonl(\.zst)?$/.test(e.name)) n++
    }
  } catch {
    // 目錄讀不到視為 0
  }
  return n
}

/** 只讀 settings.json 的 telemetry.enabled；其他內容（可能含憑證）一概不保留 */
async function readTelemetry(file: string): Promise<boolean | 'unknown'> {
  try {
    const o: unknown = JSON.parse(await readFile(file, 'utf8'))
    const enabled = (o as { telemetry?: { enabled?: unknown } } | null)?.telemetry?.enabled
    return typeof enabled === 'boolean' ? enabled : false
  } catch {
    return 'unknown'
  }
}

/** 從本機檔案系統蒐集輸入。home、codexDir 可注入以便測試 */
export async function collectSourceGapInputs(opts: { home?: string; codexDir?: string; now?: number } = {}): Promise<SourceGapInputs> {
  const home = opts.home ?? homedir()
  const now = opts.now ?? Date.now()
  const gemini = join(home, '.gemini')
  const codexDir = opts.codexDir ?? join(home, '.codex', 'sessions')
  const tmp = join(gemini, 'tmp')
  const geminiCliPresent = await exists(tmp)
  const newest = geminiCliPresent ? await newestMtimeMs(tmp) : null
  return {
    geminiCliPresent,
    geminiCliIdleDays: newest === null ? null : Math.max(0, Math.floor((now - newest) / DAY_MS)),
    geminiCliTelemetry: geminiCliPresent ? await readTelemetry(join(gemini, 'settings.json')) : 'unknown',
    antigravityPresent: (await exists(join(gemini, 'antigravity'))) || (await exists(join(gemini, 'antigravity-ide'))),
    codexDirPresent: await exists(codexDir),
    codexRolloutFiles: await countRollouts(codexDir)
  }
}

export async function detectSourceGaps(opts: { home?: string; codexDir?: string; now?: number } = {}): Promise<SourceGap[]> {
  return evaluateSourceGaps(await collectSourceGapInputs(opts))
}
