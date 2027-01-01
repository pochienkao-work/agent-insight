import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import { Scanner, runScan } from '../src/main/scan/scanner'
import { ScanScheduler } from '../src/main/scan/scheduler'

// ---------- 假資料產生器（全為自製，不含真實內容） ----------
const j = (o: object) => JSON.stringify(o) + '\n'
let seq = 0
const uid = () => `uuid-${++seq}`

const usage = { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 40 }

function assistantLine(sessionId: string, messageId: string, content: unknown[], over: Record<string, unknown> = {}, model = 'claude-test-1') {
  return j({
    type: 'assistant', sessionId, uuid: uid(), timestamp: '2026-03-01T10:00:00.000Z', cwd: 'C:\\work\\demo',
    isSidechain: false, message: { id: messageId, role: 'assistant', model, content, usage }, ...over
  })
}
const userLine = (sessionId: string, text: string, over: Record<string, unknown> = {}) =>
  j({
    type: 'user', sessionId, uuid: uid(), timestamp: '2026-03-01T09:59:00.000Z', cwd: 'C:\\work\\demo',
    isSidechain: false, message: { role: 'user', content: text }, ...over
  })

// ---------- 測試環境 ----------
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_scan_${suffix}`, user: `cm_scan_app_${suffix}`, password: 'test-only-password' }

async function probe(): Promise<boolean> {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: 'postgres', connectionTimeoutMillis: 2000 })
  try { await c.connect(); await c.end(); return true } catch { return false }
}
const available = await probe()

async function adminSql(db: string, sql: string) {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: db })
  await c.connect()
  try { await c.query(sql) } finally { await c.end() }
}

describe.skipIf(!available)('掃描與寫入（需要 PostgreSQL）', () => {
  let pool: pg.Pool
  let root: string
  let dir: string // 模擬 ~/.claude/projects

  const count = async (table: string) => Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count)

  beforeAll(async () => {
    await migrate(cfg)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
    root = mkdtempSync(join(tmpdir(), 'cm-scan-'))
  })

  afterAll(async () => {
    await pool?.end()
    await adminSql('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await adminSql('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
    rmSync(root, { recursive: true, force: true })
  })

  beforeEach(async () => {
    // 每個測試使用全新的目錄與乾淨的資料表
    dir = mkdtempSync(join(root, 'p-'))
    await adminSql(cfg.database, 'TRUNCATE tool_call, usage, message_part, message, session, project, scan_state, app_setting RESTART IDENTITY CASCADE')
  })

  const writeTranscript = (folder: string, name: string, content: string) => {
    mkdirSync(join(dir, folder), { recursive: true })
    const p = join(dir, folder, name)
    writeFileSync(p, content)
    return p
  }

  const sampleSession = (s = 'sess-1') =>
    userLine(s, '請統計本週用量') +
    assistantLine(s, 'msg-1', [{ type: 'text', text: '好的，' }]) +
    assistantLine(s, 'msg-1', [{ type: 'tool_use', id: 'tu-1', name: 'Write', input: { file_path: 'C:\\work\\out.txt', content: '不應被保存' } }]) +
    assistantLine(s, 'msg-1', [{ type: 'text', text: '已完成。' }], { attributionSkill: 'demo-skill' }) +
    j({ type: 'ai-title', sessionId: s, aiTitle: 'AI 標題' })

  it('同一則訊息被拆成多行：只算一則訊息、一筆 usage，全文片段各自保存', async () => {
    writeTranscript('proj-a', 'sess-1.jsonl', sampleSession())
    const r = await runScan(pool, dir, 'import')

    expect(r.stats.assistantFragments).toBe(3)
    expect(await count('message')).toBe(2) // 1 則提問 + 1 則 assistant
    expect(await count('usage')).toBe(1)
    expect(Number((await pool.query('SELECT sum(output_tokens) AS s FROM usage')).rows[0].s)).toBe(20) // 不是 60
    expect(await count('message_part')).toBe(3) // 提問 1 + 文字片段 2
    const m = (await pool.query(`SELECT skill, model, source, sidechain FROM message WHERE role = 'assistant'`)).rows[0]
    expect(m).toEqual({ skill: 'demo-skill', model: 'claude-test-1', source: 'claude-code', sidechain: false })
    const tc = (await pool.query('SELECT name, file_path FROM tool_call')).rows
    expect(tc).toEqual([{ name: 'Write', file_path: 'C:\\work\\out.txt' }])
    // 工具輸入內容不應落入資料庫
    const leaked = await pool.query(`SELECT 1 FROM message_part WHERE content LIKE '%不應被保存%'`)
    expect(leaked.rowCount).toBe(0)
    const s = (await pool.query('SELECT title, title_origin, project_id FROM session')).rows[0]
    expect(s.title).toBe('AI 標題')
    expect(s.title_origin).toBe('ai')
    expect((await pool.query('SELECT folder_key, display_path FROM project')).rows[0]).toEqual({ folder_key: 'proj-a', display_path: 'C:\\work\\demo' })
  })

  it('重複匯入同一批資料：不產生重複列（冪等）', async () => {
    writeTranscript('proj-a', 'sess-1.jsonl', sampleSession())
    await runScan(pool, dir, 'import')
    const before = [await count('message'), await count('usage'), await count('message_part'), await count('tool_call')]
    const again = await runScan(pool, dir, 'import')
    const after = [await count('message'), await count('usage'), await count('message_part'), await count('tool_call')]
    expect(after).toEqual(before)
    expect(again.stats.messagesNew).toBe(0)
    expect(again.stats.partsNew).toBe(0)
    expect(again.stats.usageNew).toBe(0)
  })

  it('第一次定時掃描只建立基準線，不匯入既有歷史；之後新增的內容會被匯入', async () => {
    const f = writeTranscript('proj-a', 'sess-1.jsonl', sampleSession())

    const first = await runScan(pool, dir, 'incremental')
    expect(first.baseline).toBe(true)
    expect(first.filesBaselined).toBe(1)
    expect(await count('message')).toBe(0)

    appendFileSync(f, userLine('sess-1', '新的提問') + assistantLine('sess-1', 'msg-2', [{ type: 'text', text: '新的回答' }]))
    const second = await runScan(pool, dir, 'incremental')
    expect(second.baseline).toBe(false)
    expect(second.stats.messagesNew).toBe(2)
    expect(await count('message')).toBe(2) // 歷史仍未匯入

    // 新出現的檔案從頭匯入
    writeTranscript('proj-a', 'sess-2.jsonl', userLine('sess-2', '另一個 session') + assistantLine('sess-2', 'msg-9', [{ type: 'text', text: 'ok' }]))
    const third = await runScan(pool, dir, 'incremental')
    expect(third.stats.messagesNew).toBe(2)
    expect(await count('message')).toBe(4)

    // 使用者手動匯入後，歷史補齊且不與已匯入的重複
    const imp = await runScan(pool, dir, 'import')
    expect(imp.stats.messagesNew).toBe(2) // 只有 sess-1 的歷史（1 提問 + 1 assistant）
    expect(await count('message')).toBe(6)
  })

  it('檔案沒有變動時略過；未寫完的最後一行等下次再讀', async () => {
    const f = writeTranscript('proj-a', 'sess-1.jsonl', userLine('sess-1', '起始'))
    await runScan(pool, dir, 'incremental') // 基準線

    const full = userLine('sess-1', '完整的一行')
    const half = userLine('sess-1', '寫到一半的一行')
    appendFileSync(f, full + half.slice(0, 40)) // 第二行沒寫完，也沒有換行
    const r1 = await runScan(pool, dir, 'incremental')
    expect(r1.stats.promptsNew).toBe(1)
    expect(await count('message')).toBe(1)

    const same = await runScan(pool, dir, 'incremental')
    expect(same.filesUnchanged).toBe(1)
    expect(same.stats.promptsNew).toBe(0)

    appendFileSync(f, half.slice(40)) // 補完並換行
    const r2 = await runScan(pool, dir, 'incremental')
    expect(r2.stats.promptsNew).toBe(1)
    expect(await count('message')).toBe(2)
    expect(r2.stats.invalidLines).toBe(0)
  })

  it('檔案被改寫變小時從頭重讀', async () => {
    const f = writeTranscript('proj-a', 'sess-1.jsonl', userLine('sess-1', 'A'.repeat(200)))
    await runScan(pool, dir, 'incremental') // 基準線
    writeFileSync(f, userLine('sess-1', '改寫後'))
    const r = await runScan(pool, dir, 'incremental')
    expect(r.stats.promptsNew).toBe(1)
  })

  it('原始檔案被刪除後，資料庫內已保存的資料仍在（FR-03）', async () => {
    const f = writeTranscript('proj-a', 'sess-1.jsonl', sampleSession())
    await runScan(pool, dir, 'import')
    unlinkSync(f)
    const r = await runScan(pool, dir, 'incremental')
    expect(r.filesTotal).toBe(0)
    expect(await count('message')).toBe(2)
    expect(await count('message_part')).toBe(3)
  })

  it('subagent 檔案：計入用量並標記 sidechain，但裡面的 user 行不算使用者提問', async () => {
    const s = 'sess-1'
    writeTranscript('proj-a', 'sess-1.jsonl', userLine(s, '主對話提問'))
    mkdirSync(join(dir, 'proj-a', s, 'subagents'), { recursive: true })
    writeFileSync(
      join(dir, 'proj-a', s, 'subagents', 'agent-x.jsonl'),
      userLine(s, '主 AI 給 subagent 的指示', { isSidechain: true }) +
        assistantLine(s, 'msg-sub', [{ type: 'text', text: 'subagent 回答' }], { isSidechain: true })
    )
    await runScan(pool, dir, 'import')
    const rows = (await pool.query(`SELECT role, sidechain FROM message ORDER BY role`)).rows
    expect(rows).toEqual([{ role: 'assistant', sidechain: true }, { role: 'user', sidechain: false }])
    expect(await count('usage')).toBe(1)
  })

  it('損毀的行會被計數並略過，其餘照常寫入', async () => {
    writeTranscript('proj-a', 'sess-1.jsonl', userLine('sess-1', '正常提問') + '{"type":"assistant", 壞掉\n' + userLine('sess-1', '第二個提問'))
    const r = await runScan(pool, dir, 'import')
    expect(r.stats.invalidLines).toBe(1)
    expect(r.stats.promptsNew).toBe(2)
    expect(r.filesFailed).toBe(0)
  })

  it('<synthetic> 模型不寫入 usage', async () => {
    writeTranscript('proj-a', 'sess-1.jsonl', assistantLine('sess-1', 'msg-s', [{ type: 'text', text: 'x' }], {}, '<synthetic>'))
    await runScan(pool, dir, 'import')
    expect(await count('message')).toBe(1)
    expect(await count('usage')).toBe(0)
  })

  it('自訂標題優先於 AI 標題，不論先後順序', async () => {
    writeTranscript('proj-a', 'sess-1.jsonl',
      j({ type: 'custom-title', sessionId: 'sess-1', customTitle: '我的標題' }) +
      j({ type: 'ai-title', sessionId: 'sess-1', aiTitle: 'AI 標題' }) + userLine('sess-1', 'q'))
    await runScan(pool, dir, 'import')
    expect((await pool.query('SELECT title, title_origin FROM session')).rows[0]).toEqual({ title: '我的標題', title_origin: 'custom' })
    // 之後再來的 ai-title 不能覆蓋 custom
    writeTranscript('proj-a', 'sess-1b.jsonl', j({ type: 'ai-title', sessionId: 'sess-1', aiTitle: '更新的 AI 標題' }))
    await runScan(pool, dir, 'import')
    expect((await pool.query('SELECT title FROM session')).rows[0].title).toBe('我的標題')
  })

  it('讀取區塊小於一行時仍可正確處理', async () => {
    writeTranscript('proj-a', 'sess-1.jsonl', sampleSession())
    const r = await runScan(pool, dir, 'import', { chunkBytes: 64 })
    expect(r.filesFailed).toBe(0)
    expect(await count('message')).toBe(2)
    expect(await count('message_part')).toBe(3)
  })

  it('目錄不存在時回傳空結果，不丟錯誤', async () => {
    const r = await runScan(pool, join(dir, '不存在'), 'incremental')
    expect(r.filesTotal).toBe(0)
  })

  it('Scanner：掃描進行中時，定時掃描共用同一次結果，手動匯入則被拒絕', async () => {
    writeTranscript('proj-a', 'sess-1.jsonl', sampleSession())
    const sc = new Scanner(() => pool, () => dir)
    const a = sc.runIncremental()
    const b = sc.runIncremental()
    expect(sc.isRunning).toBe(true)
    await expect(sc.runImport()).rejects.toThrow(/掃描進行中/)
    expect(await a).toBe(await b)
    expect(sc.isRunning).toBe(false)
    await expect(sc.runImport()).resolves.toBeTruthy()
  })
})

describe('ScanScheduler', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const summary = {} as any

  it('啟動後立即執行一次，之後每個間隔再執行', async () => {
    const runScan = vi.fn().mockResolvedValue(summary)
    const s = new ScanScheduler({ getIntervalMinutes: () => 10, ensureDatabase: async () => true, runScan })
    s.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(runScan).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(9 * 60_000)
    expect(runScan).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(runScan).toHaveBeenCalledTimes(2)
    s.stop()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(runScan).toHaveBeenCalledTimes(2)
  })

  it('資料庫尚未就緒時略過這次掃描，下一個週期再嘗試連線', async () => {
    let ready = false
    const ensureDatabase = vi.fn(async () => ready)
    const runScan = vi.fn().mockResolvedValue(summary)
    const results: boolean[] = []
    const s = new ScanScheduler({ getIntervalMinutes: () => 10, ensureDatabase, runScan, onResult: (r) => results.push(r.ok) })
    s.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(runScan).not.toHaveBeenCalled()
    ready = true
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(ensureDatabase).toHaveBeenCalledTimes(2)
    expect(runScan).toHaveBeenCalledTimes(1)
    expect(results).toEqual([false, true])
    s.stop()
  })

  it('掃描拋出錯誤時不會中斷排程', async () => {
    const runScan = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(summary)
    const results: string[] = []
    const s = new ScanScheduler({
      getIntervalMinutes: () => 5, ensureDatabase: async () => true, runScan,
      onResult: (r) => results.push(r.ok ? 'ok' : r.reason)
    })
    s.start()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(results).toEqual(['boom', 'ok'])
    s.stop()
  })

  it('間隔變更後，下一次掃描依新的間隔', async () => {
    let minutes = 10
    const runScan = vi.fn().mockResolvedValue(summary)
    const s = new ScanScheduler({ getIntervalMinutes: () => minutes, ensureDatabase: async () => true, runScan })
    s.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(runScan).toHaveBeenCalledTimes(1)
    minutes = 2
    await s.reschedule()
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(runScan).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(runScan).toHaveBeenCalledTimes(3)
    s.stop()
  })
})
