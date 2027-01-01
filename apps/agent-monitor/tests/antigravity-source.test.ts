import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import { getIdentity } from '../src/main/identity'
import { runScan } from '../src/main/scan/scanner'
import { antigravityAdapter } from '../src/main/sources/antigravity'
import { decodeGeneration, readGenerations } from '../src/main/sources/antigravity-db'
import { geminiAdapter } from '../src/main/sources/gemini'
import { genMetadata, step, userStep, writeConversation, writeConversationDb, writeSummariesDb } from './fixtures/antigravity-sample'

const planner = (i: number, extra: Record<string, unknown> = {}) => step(i, 'PLANNER_RESPONSE', { content: `回應 ${i}`, ...extra })

describe('Antigravity 用量解析', () => {
  it('取出 step、model 與 token；沒有用量或格式不符時留空，不寫 0', () => {
    expect(decodeGeneration(genMetadata({ steps: [1, 2, 200], model: 'm-x', usage: { input: 500, output: 30, cacheRead: 70 } }))).toEqual({
      steps: [1, 2, 200], model: 'm-x', usage: { inputTokens: 500, outputTokens: 30, cacheCreationTokens: 0, cacheReadTokens: 70 }
    })
    expect(decodeGeneration(genMetadata({ steps: [1], model: 'm-x' }))!.usage).toBeUndefined()
    expect(decodeGeneration(Buffer.from([0xff, 0xff, 0xff]))).toBeUndefined()
    // 輸出合計（欄位 3）與細分（9＋10）不一致：視為欄位語意改變，不採用
    const bad = genMetadata({ steps: [1], usage: { input: 1, output: 10 } })
    const i = bad.indexOf(Buffer.from([9 * 8, 10]))
    bad[i + 1] = 9
    expect(decodeGeneration(bad)!.usage).toBeUndefined()
  })

  it('缺表回報 unsupported；損壞的檔案回報可重試', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ag-db-'))
    try {
      writeSummariesDb(join(dir, 'other.db'), [])
      expect(readGenerations(join(dir, 'other.db'))).toEqual({ ok: false, reason: 'unsupported' })
      writeFileSync(join(dir, 'broken.db'), 'not a database at all, just text'.repeat(20))
      expect(readGenerations(join(dir, 'broken.db'))).toEqual({ ok: false, reason: 'retry' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_ags_${suffix}`, user: `cm_ags_app_${suffix}`, password: 'test-only-password' }
const admin = (database: string) => new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database, connectionTimeoutMillis: 2000 })
async function probe(): Promise<boolean> {
  const c = admin('postgres')
  try { await c.connect(); await c.end(); return true } catch { return false }
}
const available = await probe()

describe.skipIf(!available)('Antigravity 掃描與寫入（需要 PostgreSQL）', () => {
  let pool: pg.Pool
  let base: string
  let home: string
  const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows
  const roots = () => [{ adapter: geminiAdapter, root: home }, { adapter: antigravityAdapter, root: home }]
  const usage = () => q(`SELECT m.session_id, m.external_id, m.model, u.input_tokens::int AS i, u.output_tokens::int AS o, u.cache_read_tokens::int AS cr
                         FROM message m LEFT JOIN usage u ON u.message_id = m.id WHERE m.role = 'assistant' ORDER BY 1, 2`)

  beforeAll(async () => {
    await migrate(cfg)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
    base = mkdtempSync(join(tmpdir(), 'cm-ag-'))
  })
  afterAll(async () => {
    await pool?.end()
    const c = admin('postgres')
    await c.connect()
    await c.query(`DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await c.query(`DROP ROLE IF EXISTS "${cfg.user}"`)
    await c.end()
    rmSync(base, { recursive: true, force: true })
  })
  beforeEach(async () => {
    home = mkdtempSync(join(base, 'h-'))
    const c = admin(cfg.database)
    await c.connect()
    await c.query('TRUNCATE tool_call, usage, message_part, message, session, project, scan_state, app_setting RESTART IDENTITY CASCADE')
    await c.end()
  })

  const transcript = userStep(0, '做一件事') + planner(1, { tool_calls: [{ name: 'write_file', args: { Path: 'C:\\w\\a.ts', Content: 'x' } }] }) + planner(3)
  const gens = [
    { steps: [1, 2], model: 'm-a', usage: { input: 100, output: 10 } },
    { steps: [3], model: 'm-b', usage: { input: 200, output: 20, cacheRead: 90 } }
  ]

  it('獨立來源、取得 model 與 token；兩個目錄的同一對話只計一次；重複匯入冪等', async () => {
    writeConversation(join(home, 'antigravity-ide'), 'c1', transcript, gens)
    writeConversation(join(home, 'antigravity'), 'c1', transcript, gens)
    for (let i = 0; i < 2; i++) expect((await runScan(pool, roots(), 'import')).filesFailed).toBe(0)
    expect(await q('SELECT source, is_subagent FROM session')).toEqual([{ source: 'antigravity', is_subagent: false }])
    expect(await usage()).toEqual([
      { session_id: 'c1', external_id: 'step-1', model: 'm-a', i: 100, o: 10, cr: 0 },
      { session_id: 'c1', external_id: 'step-3', model: 'm-b', i: 200, o: 20, cr: 90 }
    ])
    expect(await q('SELECT file_path FROM tool_call')).toEqual([{ file_path: 'C:\\w\\a.ts' }])
  })

  it('沒有 .db 的對話只有訊息，沒有 usage 列', async () => {
    writeConversation(join(home, 'antigravity'), 'c2', transcript)
    await runScan(pool, roots(), 'import')
    expect((await usage()).map((x) => [x.model, x.i])).toEqual([[null, null], [null, null]])
  })

  it('子對話：寫入主對話關聯；派工內容是 sidechain、不算提問', async () => {
    const app = join(home, 'antigravity')
    writeConversation(app, 'parent', transcript, gens)
    writeConversation(app, 'kid', step(0, 'SYSTEM_MESSAGE', { source: 'SYSTEM', content: '<SYSTEM_MESSAGE>\n請產生圖片\n</SYSTEM_MESSAGE>' }) + planner(1) +
      step(2, 'SYSTEM_MESSAGE', { source: 'SYSTEM', content: '系統通知' }), [{ steps: [1], model: 'm-a', usage: { input: 5, output: 1 } }])
    writeSummariesDb(join(app, 'conversation_summaries.db'), [{ id: 'parent' }, { id: 'kid', parentId: 'parent', agentName: 'research' }])
    await runScan(pool, roots(), 'import')
    expect(await q(`SELECT is_subagent, parent_session_id, agent_name FROM session WHERE session_id = 'kid'`)).toEqual([{ is_subagent: true, parent_session_id: 'parent', agent_name: 'research' }])
    expect(await q(`SELECT m.role, m.sidechain, p.content FROM message m JOIN message_part p ON p.message_id = m.id WHERE m.session_id = 'kid' ORDER BY m.ts`)).toEqual([
      { role: 'user', sidechain: true, content: '請產生圖片' },
      { role: 'assistant', sidechain: true, content: '回應 1' }
    ])
    expect(await q(`SELECT count(*)::int AS n FROM message WHERE role = 'user' AND NOT sidechain`)).toEqual([{ n: 1 }])
  })

  it('標題：title → preview（跨目錄、遮罩限長）→ 子 Agent 名稱；都沒有就留空', async () => {
    const app = join(home, 'antigravity')
    const ide = join(home, 'antigravity-ide')
    writeConversation(app, 'titled', transcript)
    writeConversation(ide, 'old', transcript)
    writeConversation(app, 'kid', step(0, 'SYSTEM_MESSAGE', { source: 'SYSTEM', content: '派工' }) + planner(1))
    writeConversation(app, 'none', transcript)
    writeSummariesDb(join(app, 'conversation_summaries.db'), [
      { id: 'titled', title: '整理報表', preview: '不採用' },
      { id: 'old', preview: `/demo password=Sup3rS3cret99 ${'長'.repeat(100)}` },
      { id: 'kid', parentId: 'titled', agentName: 'research' },
      { id: 'none' },
      { id: 'never-imported', title: '沒有 transcript' }
    ])
    await runScan(pool, roots(), 'import', { mask: true })
    const rows = await q('SELECT session_id, title, title_origin FROM session ORDER BY session_id')
    expect(rows.map((r) => [r.session_id, r.session_id === 'old' ? null : r.title])).toEqual([['kid', '子 Agent：research'], ['none', null], ['old', null], ['titled', '整理報表']])
    const old = rows.find((r) => r.session_id === 'old')!
    expect(Array.from(old.title as string)).toHaveLength(80)
    expect(old.title).toContain('已遮罩')
    expect(old.title).not.toContain('Sup3rS3cret99')
  })

  it('已匯入的 session 在定時掃描時補上標題，不匯入基準線之前的歷史；使用者自訂標題不覆蓋', async () => {
    const app = join(home, 'antigravity')
    writeConversation(app, 'baseline', transcript)
    await runScan(pool, roots(), 'incremental')
    writeConversation(app, 'a', transcript)
    writeConversation(app, 'b', transcript)
    await runScan(pool, roots(), 'incremental')
    await pool.query("UPDATE session SET title = '自訂', title_origin = 'custom' WHERE session_id = 'b'")
    writeSummariesDb(join(app, 'conversation_summaries.db'), [{ id: 'baseline', title: 'X' }, { id: 'a', title: '新標題' }, { id: 'b', title: '外部標題' }])
    const before = await q('SELECT count(*)::int AS n FROM message')
    await runScan(pool, roots(), 'incremental')
    expect(await q('SELECT session_id, title FROM session ORDER BY 1')).toEqual([{ session_id: 'a', title: '新標題' }, { session_id: 'b', title: '自訂' }])
    expect(await q('SELECT count(*)::int AS n FROM message')).toEqual(before)
  })

  it('.db 之後才寫入：定時掃描只靠 .db 變動就能補上，且不匯入基準線之前的歷史', async () => {
    const app = join(home, 'antigravity')
    writeConversation(app, 'old', transcript, gens)
    await runScan(pool, roots(), 'incremental') // 第一次：只建立基準線
    expect(await q('SELECT count(*)::int AS n FROM message')).toEqual([{ n: 0 }])
    writeConversation(app, 'new', transcript)
    await runScan(pool, roots(), 'incremental')
    expect((await usage()).map((x) => x.i)).toEqual([null, null])
    writeConversation(app, 'new', transcript, gens)
    await runScan(pool, roots(), 'incremental')
    expect((await usage()).map((x) => [x.session_id, x.model, x.i])).toEqual([['new', 'm-a', 100], ['new', 'm-b', 200]])
    // 基準線之前的對話追加內容：只匯入新增的部分
    appendFileSync(join(app, 'brain', 'old', '.system_generated', 'logs', 'transcript_full.jsonl'), planner(4))
    await runScan(pool, roots(), 'incremental')
    expect(await q(`SELECT external_id FROM message WHERE session_id = 'old'`)).toEqual([{ external_id: 'step-4' }])
  })

  it('.db 暫時讀不到：不寫用量、下次掃描即使檔案沒變也重讀', async () => {
    const app = join(home, 'antigravity')
    writeConversation(app, 'c1', transcript, gens)
    const db = join(app, 'conversations', 'c1.db')
    writeFileSync(db, 'garbage'.repeat(100))
    await runScan(pool, roots(), 'import')
    expect(await q('SELECT mtime_ms FROM scan_state')).toEqual([{ mtime_ms: null }])
    expect(await q('SELECT count(*)::int AS n FROM usage')).toEqual([{ n: 0 }])
    rmSync(db)
    writeConversationDb(db, gens)
    await runScan(pool, roots(), 'incremental')
    expect(await q('SELECT count(*)::int AS n FROM usage')).toEqual([{ n: 2 }])
  })

  it('舊版寫成 gemini 的對話：掃描時改歸屬並補 model／token，不產生重複', async () => {
    const id = getIdentity()
    writeConversation(join(home, 'antigravity-ide'), 'legacy', transcript, gens)
    // 以目前版本匯入後改回舊版的樣子（來源 gemini、沒有 model／usage）
    await runScan(pool, roots(), 'import')
    const c = admin(cfg.database)
    await c.connect()
    await c.query(`DELETE FROM usage; UPDATE message SET model = NULL, source = 'gemini'; UPDATE session SET source = 'gemini';
                   UPDATE project SET source = 'gemini'; UPDATE scan_state SET source = 'gemini' WHERE hostname = '${id.hostname}'`)
    await c.end()
    const before = await q('SELECT count(*)::int AS n FROM message')
    await runScan(pool, roots(), 'incremental')
    expect(await q('SELECT count(*)::int AS n FROM message')).toEqual(before)
    expect(await q('SELECT source FROM session')).toEqual([{ source: 'antigravity' }])
    expect((await usage()).map((x) => [x.model, x.i])).toEqual([['m-a', 100], ['m-b', 200]])
    expect(await q('SELECT DISTINCT source FROM scan_state')).toEqual([{ source: 'antigravity' }])
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith('agentmonitor-ag-'))).toEqual([])
  })
})
