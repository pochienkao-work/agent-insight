import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import type { Identity } from '../src/main/identity'
import { ingestBatch } from '../src/main/ingest/ingest'
import { parseLine, type ParsedLine } from '../src/main/parser/transcript'
import { getOverview } from '../src/main/queries/overview'
import { getSessionDetail, getSessionOutputs, listSessions, searchMessages } from '../src/main/queries/sessions'
import { getHourlyStats, getProjectStats, getSkillStats, getTokenStats } from '../src/main/queries/stats'
import { parseCodexFile } from '../src/main/sources/codex'
import { parseGeminiFile } from '../src/main/sources/gemini'
import { getIdentity } from '../src/main/identity'

// 多來源、多身分的查詢（FR-05、06、07、08、10）。全為自製假資料。
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_ms_${suffix}`, user: `cm_ms_app_${suffix}`, password: 'test-only-password' }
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

const ME: Identity = { osUser: 'alice', hostname: 'PC-A' }
const OTHER: Identity = { osUser: 'bob', hostname: 'PC-B' }
const wide = { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-12-31T00:00:00Z') }
const mine = { identity: ME }

// ---- 假資料 ----
const j = (o: object) => JSON.stringify(o)
const claudeLines = (session: string, tag: string) => [
  j({ type: 'user', sessionId: session, uuid: `u-${tag}`, timestamp: '2026-03-01T09:00:00.000Z', cwd: 'C:\\work\\a', isSidechain: false, message: { role: 'user', content: `Claude 提問 ${tag}` } }),
  j({ type: 'assistant', sessionId: session, uuid: `a-${tag}`, timestamp: '2026-03-01T09:00:05.000Z', cwd: 'C:\\work\\a', isSidechain: false, attributionSkill: 'demo-skill',
    message: { id: `m-${tag}`, role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: `Claude 回應 ${tag}` }, { type: 'tool_use', id: `tu-${tag}`, name: 'Write', input: { file_path: `C:\\work\\${tag}.txt` } }],
      usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } })
].map(parseLine)

const RID = 'rid-0000-1'
let ord = 0
const cl = (type: string, payload: object) => JSON.stringify({ ordinal: ord++, timestamp: '2026-03-01T10:00:00.000Z', type, payload }) + '\n'
const codexEvents = (rid = RID): ParsedLine[] => {
  ord = 0
  const text =
    cl('session_meta', { id: rid, session_id: rid, cwd: 'C:\\work\\cdx', source: 'vscode' }) +
    cl('turn_context', { model: 'gpt-5.5', cwd: 'C:\\work\\cdx' }) +
    cl('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Codex 提問' }] }) +
    cl('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex 回應' }] }) +
    cl('response_item', { type: 'function_call', name: 'shell_command', call_id: 'c1' }) +
    cl('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 1_000_000, cached_input_tokens: 0, output_tokens: 100_000, total_tokens: 1_100_000 }, total_token_usage: { total_tokens: 1_100_000 } } })
  return parseCodexFile(Buffer.from(text), { filePath: 'x', groupKey: '', subagent: false, size: 0, mtimeMs: 0 }, 0).events
}
const geminiEvents = (): ParsedLine[] => {
  const text = JSON.stringify({ sessionId: 'g-1', projectHash: 'h' }) + '\n' +
    JSON.stringify({ $set: { messages: [{ id: 'g-m1', timestamp: '2026-03-01T11:00:00.000Z', type: 'user', content: 'Gemini 提問' }, { id: 'g-m2', timestamp: '2026-03-01T11:05:00.000Z', type: 'user', content: '再問一次' }] } }) + '\n'
  return parseGeminiFile(Buffer.from(text), { filePath: 'C:\\g\\session-1.jsonl', groupKey: 'gproj', subagent: false, size: 0, mtimeMs: 0, cwd: 'C:\\work\\gem' }, 0).events
}

describe.skipIf(!available)('多來源／多身分查詢（需要 PostgreSQL）', () => {
  let pool: pg.Pool
  const load = (folder: string, source: string, events: ParsedLine[], identity: Identity = ME) =>
    ingestBatch(pool, { folderKey: folder, subagentFile: false, source, identity }, events)

  beforeAll(async () => {
    await migrate(cfg)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
  })
  afterAll(async () => {
    await pool?.end()
    await adminSql('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await adminSql('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
  })
  beforeEach(async () => {
    await adminSql(cfg.database, 'TRUNCATE tool_call, usage, message_part, message, session, project, scan_state, app_setting RESTART IDENTITY CASCADE')
    await load('proj-claude', 'claude-code', claudeLines('s-claude', 'me'))
    await load('C--work-cdx', 'codex', codexEvents())
    await load('gproj', 'gemini', geminiEvents())
    // 別人的資料（另一台電腦、另一個帳號）：不可出現在本人的任何查詢
    await load('proj-claude', 'claude-code', claudeLines('s-other', 'bob'), OTHER)
  })

  it('預設單價已內建：gpt-5.5 為 $5 / $30 每百萬 token；1M 輸入＋0.1M 輸出 = $8', async () => {
    const r = await pool.query(`SELECT input_per_mtok::float AS i, output_per_mtok::float AS o FROM model_price WHERE model = 'gpt-5.5'`)
    expect(r.rows[0]).toEqual({ i: 5, o: 30 })
    const t = await getTokenStats(pool, wide, { source: 'codex', identity: ME })
    expect(t.totals.costUsd).toBeCloseTo(5 + 3, 6)
    expect(t.totals).toMatchObject({ costAvailable: true, costIncomplete: false })
  })

  it('「全部」：合併 Claude 與 Codex 的 token，Gemini 無 token 以 noTokenSources 標示，費用標為不完整；他人資料不計入', async () => {
    const t = await getTokenStats(pool, wide, mine)
    expect(t.bySource.map((s) => s.source)).toEqual(['claude-code', 'codex', 'gemini'])
    expect(t.totals.total).toBe(1500 + 1_100_000)
    expect(t.totals.messages).toBe(2) // Claude 1 + Codex 1（Gemini 沒有回應）
    expect(t.noTokenSources).toEqual(['gemini'])
    expect(t.totals.costIncomplete).toBe(true)
    // claude-test 沒有單價 → 不計價；Codex 的 gpt-5.5 有預設單價
    expect(t.totals.costUsd).toBeCloseTo(8, 6)
    expect(t.totals.unpricedMessages).toBe(1)
  })

  it('依來源拆分：各來源加總等於合併總計；缺資料的來源費用不可用（顯示「—」）', async () => {
    const t = await getTokenStats(pool, wide, mine)
    expect(t.bySource.reduce((s, x) => s + x.total, 0)).toBe(t.totals.total)
    const by = Object.fromEntries(t.bySource.map((s) => [s.source, s]))
    expect(by['claude-code']).toMatchObject({ hasTokens: true, total: 1500, costAvailable: false, unpricedMessages: 1, prompts: 1, sessions: 1 })
    expect(by.codex).toMatchObject({ hasTokens: true, total: 1_100_000, costAvailable: true, prompts: 1 })
    expect(by.gemini).toMatchObject({ hasTokens: false, total: 0, costAvailable: false, messages: 0, prompts: 2, sessions: 1 })
  })

  it('沒有 token 紀錄的來源附上獨立的估算（chars_v1），不改動實測欄位與合計；有 token 的來源不產生估算', async () => {
    const t = await getTokenStats(pool, wide, mine)
    const by = Object.fromEntries(t.bySource.map((s) => [s.source, s]))
    // Gemini 兩則提問：「Gemini 提問」「再問一次」（含中文）→ 有估算、全部在輸入側；沒有回應文字所以輸出側為 0
    expect(by.gemini.estimate).toMatchObject({ method: 'chars_v1', outputTokens: 0, messages: 0 })
    expect(by.gemini.estimate!.inputTokens).toBeGreaterThan(0)
    expect(by.gemini.estimate!.total).toBe(by.gemini.estimate!.inputTokens)
    // 實測欄位完全不受影響，合計不含估算
    expect(by.gemini).toMatchObject({ hasTokens: false, total: 0, input: 0, output: 0, costAvailable: false })
    expect(t.totals.total).toBe(1500 + 1_100_000)
    // 有 token 紀錄的來源不產生估算
    expect(by['claude-code'].estimate).toBeUndefined()
    expect(by.codex.estimate).toBeUndefined()
    // 他人的資料不計入估算
    await load('gproj-bob', 'gemini', geminiEvents().map((e) => ('sessionId' in e ? { ...e, sessionId: 'g-bob' } : e)) as ParsedLine[], OTHER)
    const again = await getTokenStats(pool, wide, mine)
    expect(again.bySource.find((s) => s.source === 'gemini')!.estimate).toEqual(by.gemini.estimate)
  })

  it('限定來源：只回傳該來源的資料', async () => {
    const g = await getTokenStats(pool, wide, { source: 'gemini', identity: ME })
    expect(g.totals).toMatchObject({ total: 0, messages: 0, costAvailable: false })
    expect(g.bySource.map((s) => s.source)).toEqual(['gemini'])
    expect(g.noTokenSources).toEqual(['gemini'])
    const c = await getTokenStats(pool, wide, { source: 'claude-code', identity: ME })
    expect(c.totals.total).toBe(1500)
    expect(c.byModel.map((m) => m.model)).toEqual(['claude-test'])
  })

  it('他人（另一台電腦／帳號）的資料不會出現在本人的查詢；換成他的身分則只看到他的', async () => {
    expect((await getTokenStats(pool, wide, mine)).totals.total).toBe(1500 + 1_100_000)
    const bob = await getTokenStats(pool, wide, { identity: OTHER })
    expect(bob.totals.total).toBe(1500)
    expect(bob.bySource.map((s) => s.source)).toEqual(['claude-code'])
    const sessions = await listSessions(pool, {}, new Date('2026-06-01T00:00:00Z'), mine)
    expect(sessions.map((s) => s.sessionId).sort()).toEqual(['g-1', 'rid-0000-1', 's-claude'])
    expect(await getSessionDetail(pool, 's-other', mine)).toBeNull()
    expect(await getSessionOutputs(pool, 's-other', mine)).toBeNull()
    expect((await getSessionDetail(pool, 's-claude', mine))?.session.source).toBe('claude-code')
    const hits = await searchMessages(pool, { q: '提問' }, new Date('2026-06-01T00:00:00Z'), mine)
    expect(hits.hits.every((h) => !h.snippet.includes('bob'))).toBe(true)
    expect(hits.total).toBe(3) // Claude、Codex、Gemini 各 1 則含「提問」；Bob 的不計入
  })

  it('專案統計：沒有 token 的來源（Gemini）也會列出，且標明來源', async () => {
    const p = await getProjectStats(pool, wide, undefined, mine)
    expect(p.map((x) => [x.source, x.folderKey])).toEqual([
      ['codex', 'C--work-cdx'],
      ['claude-code', 'proj-claude'],
      ['gemini', 'gproj']
    ])
    const g = p.find((x) => x.source === 'gemini')!
    expect(g).toMatchObject({ total: 0, sessions: 1, costAvailable: false, displayPath: 'C:\\work\\gem' })
  })

  it('專屬概念：Claude 與「全部」為 SKILL（只算 Claude）；Codex 為工具呼叫；Gemini 只有次數', async () => {
    const all = await getSkillStats(pool, wide, mine)
    expect(all.concept).toBe('skill')
    expect(all.totalMessages).toBe(1) // 只算 Claude 的回應，Codex 回應不被算成「未使用 SKILL」
    expect(all.rows).toEqual([{ skill: 'demo-skill', messages: 1, tokens: 1500, share: 1 }])
    expect(all.tools.map((t) => [t.source, t.name, t.calls]).sort()).toEqual([['claude-code', 'Write', 1], ['codex', 'shell_command', 1]])

    const cdx = await getSkillStats(pool, wide, { source: 'codex', identity: ME })
    expect(cdx.concept).toBe('tool')
    expect(cdx.rows).toEqual([])
    expect(cdx.tools).toEqual([{ source: 'codex', name: 'shell_command', calls: 1, messages: 1 }])

    expect((await getSkillStats(pool, wide, { source: 'gemini', identity: ME })).concept).toBe('activity')
  })

  it('Codex／Gemini 的 SKILL：依讀取次數呈現（無 token）；沒有 SKILL 紀錄的來源維持原本呈現', async () => {
    ord = 0
    const rid = 'rid-skill-1'
    const readSkill = (id: string, path: string) =>
      cl('response_item', { type: 'custom_tool_call', name: 'exec', call_id: id, input: `tools.shell_command(${JSON.stringify({ command: `cat '${path}'` })})` })
    const text =
      cl('session_meta', { id: rid, session_id: rid, cwd: 'C:\\work\\cdx', source: 'vscode' }) +
      cl('turn_context', { model: 'gpt-5.5', cwd: 'C:\\work\\cdx' }) +
      cl('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'a' }] }) +
      readSkill('s1', 'C:\\x\\skills\\plan-pilot\\SKILL.md') +
      readSkill('s2', '/x/skills/plan-pilot/SKILL.md') +
      readSkill('s3', '/x/skills/debugger/SKILL.md') +
      cl('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1, total_tokens: 11 }, total_token_usage: { total_tokens: 11 } } })
    await load('C--work-cdx', 'codex', parseCodexFile(Buffer.from(text), { filePath: 'y', groupKey: '', subagent: false, size: 0, mtimeMs: 0 }, 0).events)
    const cdx = await getSkillStats(pool, wide, { source: 'codex', identity: ME })
    expect(cdx).toMatchObject({ concept: 'skill', basis: 'reads', totalMessages: 3 })
    expect(cdx.rows).toEqual([
      { skill: 'plan-pilot', messages: 2, tokens: 0, share: 2 / 3 },
      { skill: 'debugger', messages: 1, tokens: 0, share: 1 / 3 }
    ])
    // 「全部」仍以 Claude 的歸屬為主；Gemini 沒有任何 SKILL 紀錄，維持只有次數與時段
    expect((await getSkillStats(pool, wide, mine)).basis).toBe('attribution')
    expect(await getSkillStats(pool, wide, { source: 'gemini', identity: ME })).toMatchObject({ concept: 'activity', basis: 'attribution' })
  })

  it('每小時統計與總覽也依範圍過濾；總覽帶有來源拆分', async () => {
    const h = await getHourlyStats(pool, wide, 'UTC', { source: 'gemini', identity: ME })
    expect(h.series.reduce((s, x) => s + x.prompts, 0)).toBe(2)
    expect(h.series.reduce((s, x) => s + x.tokens, 0)).toBe(0)
    const o = await getOverview(pool, new Date(2026, 2, 1, 23, 0, 0), 'UTC', mine) // 本機時區 3/1 當天
    expect(o.bySource.map((s) => s.source)).toEqual(['claude-code', 'codex', 'gemini'])
    expect(o.noTokenSources).toEqual(['gemini'])
  })

  it('session 清單標明來源與是否有 token；可依來源篩選', async () => {
    const all = await listSessions(pool, {}, new Date('2026-06-01T00:00:00Z'), mine)
    const by = Object.fromEntries(all.map((s) => [s.source, s]))
    expect(by.gemini).toMatchObject({ hasTokens: false, tokens: 0 })
    expect(by.codex).toMatchObject({ hasTokens: true, tokens: 1_100_000 })
    const only = await listSessions(pool, { source: 'codex' }, new Date('2026-06-01T00:00:00Z'), { identity: ME })
    expect(only.map((s) => s.sessionId)).toEqual(['rid-0000-1'])
  })

  it('預設身分就是目前登入者（沒有傳 identity 時只看自己）', async () => {
    const me = getIdentity()
    await load('proj-default', 'claude-code', claudeLines('s-default', 'dflt'), me)
    const t = await getTokenStats(pool, wide)
    expect(t.totals.total).toBe(1500) // 只有以目前登入者寫入的那筆；alice／bob 的資料都不在內
  })
})
