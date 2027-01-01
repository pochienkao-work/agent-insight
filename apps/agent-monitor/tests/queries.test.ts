import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import { ingestBatch } from '../src/main/ingest/ingest'
import { parseLine } from '../src/main/parser/transcript'
import { getOverview } from '../src/main/queries/overview'
import { getSessionDetail, getSessionOutputs, likePattern, listSessions, makeSnippet, searchMessages } from '../src/main/queries/sessions'
import { getHourlyStats, getProjectStats, getSkillStats, getTokenStats } from '../src/main/queries/stats'
import { resolveRange, startOfLocalDay } from '../src/main/queries/time'

// ---------- 假資料 ----------
const j = (o: object) => JSON.stringify(o)
let seq = 0
const uid = () => `q-${++seq}`

function assistant(session: string, msgId: string, ts: string, over: { model?: string; skill?: string; text?: string; tools?: unknown[]; usage?: [number, number, number, number] } = {}) {
  const u = over.usage ?? [100, 200, 300, 400]
  const content: unknown[] = [{ type: 'text', text: over.text ?? '回答' }, ...(over.tools ?? [])]
  return j({
    type: 'assistant', sessionId: session, uuid: uid(), timestamp: ts, cwd: 'C:\\demo', isSidechain: false,
    ...(over.skill ? { attributionSkill: over.skill } : {}),
    message: { id: msgId, role: 'assistant', model: over.model ?? 'model-a', content,
      usage: { input_tokens: u[0], output_tokens: u[1], cache_creation_input_tokens: u[2], cache_read_input_tokens: u[3] } }
  })
}
const prompt = (session: string, text: string, ts: string) =>
  j({ type: 'user', sessionId: session, uuid: uid(), timestamp: ts, cwd: 'C:\\demo', isSidechain: false, message: { role: 'user', content: text } })

// ---------- 環境 ----------
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_q_${suffix}`, user: `cm_q_app_${suffix}`, password: 'test-only-password' }
async function probe() {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: 'postgres', connectionTimeoutMillis: 2000 })
  try { await c.connect(); await c.end(); return true } catch { return false }
}
const available = await probe()
async function adminSql(db: string, sql: string) {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: db })
  await c.connect()
  try { await c.query(sql) } finally { await c.end() }
}

describe('時間範圍', () => {
  it('「今日」為本機時區 0 點至現在', () => {
    const now = new Date(2026, 2, 5, 15, 30, 12)
    const r = resolveRange('today', now)
    expect(r.from).toEqual(new Date(2026, 2, 5, 0, 0, 0, 0))
    expect(r.to.getTime()).toBeGreaterThan(now.getTime())
    expect(startOfLocalDay(now)).toEqual(new Date(2026, 2, 5))
  })

  it('7d、30d 以本機 0 點為起點且含今日', () => {
    const now = new Date(2026, 2, 10, 8, 0)
    expect(resolveRange('7d', now).from).toEqual(new Date(2026, 2, 4))
    expect(resolveRange('30d', now).from).toEqual(new Date(2026, 1, 9))
    expect(resolveRange('all', now).from.getTime()).toBe(0)
  })
})

describe('搜尋輔助', () => {
  it('跳脫 LIKE 特殊字元', () => {
    expect(likePattern('100%_a\\b')).toBe('%100\\%\\_a\\\\b%')
  })

  it('片段包含關鍵字並加上省略號', () => {
    const text = '前'.repeat(100) + '關鍵字' + '後'.repeat(100)
    const s = makeSnippet(text, '關鍵字')
    expect(s).toContain('關鍵字')
    expect(s.startsWith('…') && s.endsWith('…')).toBe(true)
    expect(makeSnippet('短文字', '')).toBe('短文字')
  })
})

describe.skipIf(!available)('統計與查詢（需要 PostgreSQL）', () => {
  let pool: pg.Pool

  const load = async (folder: string, lines: string[]) => {
    const events = lines.map(parseLine)
    await ingestBatch(pool, { folderKey: folder, subagentFile: false }, events)
  }
  const setPrice = (model: string, from: string, i: number, o: number, cw: number, cr: number) =>
    pool.query(
      `INSERT INTO model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [model, i, o, cw, cr, from]
    )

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
    await adminSql(cfg.database, 'TRUNCATE tool_call, usage, message_part, message, session, project, model_price, scan_state, app_setting RESTART IDENTITY CASCADE')
  })

  const wide = { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2027-01-01T00:00:00Z') }

  it('空資料庫：所有查詢回傳空結果而不丟錯', async () => {
    const now = new Date('2026-03-05T12:00:00Z')
    const t = await getTokenStats(pool, wide)
    expect(t.totals).toMatchObject({ total: 0, messages: 0, costUsd: 0, unpricedMessages: 0 })
    expect(t.byModel).toEqual([])
    expect(await getProjectStats(pool, wide)).toEqual([])
    expect(await getSkillStats(pool, wide)).toEqual({ totalMessages: 0, rows: [], invocations: [], concept: 'skill', basis: 'attribution', tools: [] })
    expect(await getHourlyStats(pool, wide, 'UTC')).toMatchObject({ series: [], heatmap: [] })
    expect(await listSessions(pool, {}, now)).toEqual([])
    expect(await searchMessages(pool, { q: '任何' }, now)).toEqual({ total: 0, hits: [] })
    const o = await getOverview(pool, now, 'UTC')
    expect(o.tokens.total).toBe(0)
    expect(o.topProjects).toEqual([])
  })

  it('FR-04：token 依輸入／輸出／快取與模型、專案統計', async () => {
    await load('proj-a', [
      assistant('s1', 'm1', '2026-03-01T01:00:00Z', { model: 'model-a', usage: [1, 2, 3, 4] }),
      assistant('s1', 'm2', '2026-03-01T02:00:00Z', { model: 'model-b', usage: [10, 20, 30, 40] })
    ])
    await load('proj-b', [assistant('s2', 'm3', '2026-03-01T03:00:00Z', { model: 'model-a', usage: [100, 200, 300, 400] })])

    const t = await getTokenStats(pool, wide)
    expect(t.totals).toMatchObject({ input: 111, output: 222, cacheCreation: 333, cacheRead: 444, total: 1110, messages: 3 })
    const a = t.byModel.find((m) => m.model === 'model-a')!
    expect(a).toMatchObject({ input: 101, output: 202, total: 1010, messages: 2 })
    expect(t.byModel[0].model).toBe('model-a') // 依總量由高到低

    const p = await getProjectStats(pool, wide)
    expect(p.map((x) => x.folderKey)).toEqual(['proj-b', 'proj-a'])
    expect(p[0]).toMatchObject({ total: 1000, sessions: 1, messages: 1, displayPath: 'C:\\demo' })
    expect(p[1]).toMatchObject({ total: 110, messages: 2 })
    expect((await getProjectStats(pool, wide, 1)).length).toBe(1)
  })

  it('費用：沒有單價的模型不計入並標記；改價後舊資料仍以舊價計算', async () => {
    // model-a 的單價：3/1 之前每百萬 token 1 美元（四項皆同），3/10 起改為 2 美元；model-b 沒設定單價
    await setPrice('model-a', '1970-01-01T00:00:00Z', 1, 1, 1, 1)
    await setPrice('model-a', '2026-03-10T00:00:00Z', 2, 2, 2, 2)
    await load('proj-a', [
      assistant('s1', 'old', '2026-03-05T00:00:00Z', { model: 'model-a', usage: [1_000_000, 0, 0, 0] }), // 舊價 → 1 美元
      assistant('s1', 'new', '2026-03-12T00:00:00Z', { model: 'model-a', usage: [1_000_000, 0, 0, 0] }), // 新價 → 2 美元
      assistant('s1', 'nop', '2026-03-12T01:00:00Z', { model: 'model-b', usage: [1_000_000, 0, 0, 0] }) // 無單價
    ])
    const t = await getTokenStats(pool, wide)
    expect(t.totals.costUsd).toBeCloseTo(3, 6)
    expect(t.totals.unpricedMessages).toBe(1)
    expect(t.byModel.find((m) => m.model === 'model-b')).toMatchObject({ costUsd: 0, unpricedMessages: 1 })

    // 只看改價前的期間：只會用舊價
    const before = await getTokenStats(pool, { from: new Date('2026-03-01T00:00:00Z'), to: new Date('2026-03-10T00:00:00Z') })
    expect(before.totals.costUsd).toBeCloseTo(1, 6)

    // 四種 token 各自套用對應單價
    await setPrice('model-c', '1970-01-01T00:00:00Z', 3, 15, 3.75, 0.3)
    await load('proj-a', [assistant('s9', 'c1', '2026-03-12T05:00:00Z', { model: 'model-c', usage: [1_000_000, 1_000_000, 1_000_000, 1_000_000] })])
    const c = (await getTokenStats(pool, wide)).byModel.find((m) => m.model === 'model-c')!
    expect(c.costUsd).toBeCloseTo(3 + 15 + 3.75 + 0.3, 6)
  })

  it('FR-05：SKILL 占比加總為 100%，並統計斜線指令與 Skill 工具呼叫', async () => {
    const skillTool = { type: 'tool_use', id: 'tu-skill', name: 'Skill', input: { skill: 'demo' } }
    await load('proj-a', [
      assistant('s1', 'm1', '2026-03-01T01:00:00Z', { skill: 'demo' }),
      assistant('s1', 'm2', '2026-03-01T01:01:00Z', { skill: 'demo', tools: [skillTool] }),
      assistant('s1', 'm3', '2026-03-01T01:02:00Z', { skill: 'other' }),
      assistant('s1', 'm4', '2026-03-01T01:03:00Z'),
      prompt('s1', '<command-name>/demo</command-name>', '2026-03-01T01:00:00Z'),
      prompt('s1', '<command-name>/demo</command-name>', '2026-03-01T02:00:00Z'),
      prompt('s1', '一般提問', '2026-03-01T03:00:00Z')
    ])
    const s = await getSkillStats(pool, wide)
    expect(s.totalMessages).toBe(4)
    expect(s.rows.find((r) => r.skill === 'demo')).toMatchObject({ messages: 2, share: 0.5 })
    expect(s.rows.find((r) => r.skill === null)).toMatchObject({ messages: 1, share: 0.25 })
    expect(s.rows.reduce((a, r) => a + r.share, 0)).toBeCloseTo(1, 10)
    expect(s.invocations).toEqual([{ skill: 'demo', slashCommands: 2, toolCalls: 1 }])
  })

  it('FR-06：每小時統計依時區分組（UTC 16:30 在 Asia/Taipei 是隔天 00 點）', async () => {
    await load('proj-a', [
      assistant('s1', 'm1', '2026-03-01T16:30:00Z', { usage: [1, 1, 1, 1] }),
      assistant('s1', 'm2', '2026-03-01T16:45:00Z', { usage: [2, 2, 2, 2] }),
      prompt('s1', '提問', '2026-03-01T16:20:00Z'),
      assistant('s1', 'm3', '2026-03-01T17:05:00Z', { usage: [1, 0, 0, 0] })
    ])
    const tpe = await getHourlyStats(pool, wide, 'Asia/Taipei')
    expect(tpe.series).toEqual([
      { hour: '2026-03-02T00:00', messages: 2, prompts: 1, tokens: 12 },
      { hour: '2026-03-02T01:00', messages: 1, prompts: 0, tokens: 1 }
    ])
    // 2026-03-02 是星期一
    expect(tpe.heatmap.find((h) => h.hour === 0)).toMatchObject({ dow: 1, messages: 2 })

    const utc = await getHourlyStats(pool, wide, 'UTC')
    expect(utc.series.map((p) => p.hour)).toEqual(['2026-03-01T16:00', '2026-03-01T17:00'])
    expect(utc.heatmap.find((h) => h.hour === 16)).toMatchObject({ dow: 0 }) // 星期日
  })

  it('FR-07：中文關鍵字搜尋提問與回應，含分頁、跳脫字元與總數', async () => {
    await load('proj-a', [
      prompt('s1', '請幫我統計 100% 的用量', '2026-03-01T01:00:00Z'),
      assistant('s1', 'm1', '2026-03-01T01:01:00Z', { text: '已統計完成，結果如下' }),
      assistant('s1', 'm2', '2026-03-01T01:02:00Z', { text: '另一則無關的回答' })
    ])
    await load('proj-b', [prompt('s2', '統計的第二個專案提問', '2026-03-02T01:00:00Z')])

    const r = await searchMessages(pool, { q: '統計' })
    expect(r.total).toBe(3)
    expect(r.hits[0]).toMatchObject({ role: 'user', folderKey: 'proj-b' }) // 新到舊
    expect(r.hits.every((h) => h.snippet.includes('統計'))).toBe(true)

    expect((await searchMessages(pool, { q: '統計', limit: 2 })).hits.length).toBe(2)
    expect((await searchMessages(pool, { q: '統計', limit: 2, offset: 2 })).hits.length).toBe(1)

    // 特殊字元當成字面比對，不是萬用字元
    expect((await searchMessages(pool, { q: '100%' })).total).toBe(1)
    expect((await searchMessages(pool, { q: '%' })).total).toBe(1)
    expect((await searchMessages(pool, { q: '_' })).total).toBe(0)
    // 大小寫不分
    await load('proj-a', [prompt('s1', 'Hello World', '2026-03-03T00:00:00Z')])
    expect((await searchMessages(pool, { q: 'hello world' })).total).toBe(1)
    // 空白關鍵字回傳最近訊息
    expect((await searchMessages(pool, { q: '  ' })).total).toBe(5)
  })

  it('FR-08：由 Edit / Write 推算 session 的檔案變更；完整對話可還原全文順序', async () => {
    const w = (id: string, name: string, file: string) => ({ type: 'tool_use', id, name, input: { file_path: file, content: 'x', old_string: 'a', new_string: 'b' } })
    await load('proj-a', [
      prompt('s1', '請建立檔案', '2026-03-01T01:00:00Z'),
      assistant('s1', 'm1', '2026-03-01T01:01:00Z', { text: '第一段', tools: [w('t1', 'Write', 'C:\\w\\a.txt')] }),
      assistant('s1', 'm1', '2026-03-01T01:01:01Z', { text: '第二段', tools: [w('t2', 'Edit', 'C:\\w\\a.txt'), w('t3', 'Edit', 'C:\\w\\b.txt')] }),
      assistant('s1', 'm2', '2026-03-01T01:02:00Z', { tools: [{ type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'echo' } }] })
    ])
    const o = (await getSessionOutputs(pool, 's1'))!
    expect(o.session.changedFiles).toBe(2)
    expect(o.files.map((f) => [f.filePath, f.tools, f.changes])).toEqual([
      ['C:\\w\\a.txt', ['Edit', 'Write'], 2],
      ['C:\\w\\b.txt', ['Edit'], 1]
    ])
    expect(await getSessionOutputs(pool, '不存在')).toBeNull()

    const d = (await getSessionDetail(pool, 's1'))!
    expect(d.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant'])
    expect(d.messages[1].text).toBe('第一段\n第二段') // 依寫入順序還原
    expect(d.session.messages).toBe(3)
  })

  it('總覽：今日範圍、最燒專案 Top N、最近 session', async () => {
    const now = new Date()
    const t = (offsetMin: number) => new Date(now.getTime() - offsetMin * 60_000).toISOString()
    // 只在 2 分鐘前（必定落在「現在」之前）；若剛好跨過本機 0 點，今日量會為 0，故用「昨天」資料另外驗證排除
    await load('proj-a', [assistant('s1', 'today', t(2), { usage: [10, 10, 10, 10] }), prompt('s1', '今日提問', t(3))])
    await load('proj-b', [assistant('s2', 'yesterday', new Date(now.getTime() - 3 * 86_400_000).toISOString(), { usage: [5, 5, 5, 5] })])

    const startToday = startOfLocalDay(now).getTime()
    const o = await getOverview(pool, now, 'UTC')
    const inToday = now.getTime() - 2 * 60_000 >= startToday
    expect(o.tokens.total).toBe(inToday ? 40 : 0)
    expect(o.topProjects.map((p) => p.folderKey)).toEqual(inToday ? ['proj-a'] : [])
    expect(o.recentSessions.map((s) => s.sessionId)[0]).toBe('s1')
    expect(o.recentSessions.length).toBe(2) // 最近 session 不限於今日
  })
})
