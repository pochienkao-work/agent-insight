import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import type { Identity } from '../src/main/identity'
import { ingestBatch } from '../src/main/ingest/ingest'
import type { ParsedLine } from '../src/main/parser/transcript'
import { listPriceSummaries } from '../src/main/prices'
import { getSessionDetail } from '../src/main/queries/sessions'
import { getHourlyStats, getTokenStats } from '../src/main/queries/stats'
import { fmtCost } from '../src/renderer/format'

// 單價對應估算、子 Agent、動作時間軸。全為假資料。
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_agq_${suffix}`, user: `cm_agq_app_${suffix}`, password: 'test-only-password' }
const admin = (database: string) => new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database, connectionTimeoutMillis: 2000 })
async function probe(): Promise<boolean> {
  const c = admin('postgres')
  try { await c.connect(); await c.end(); return true } catch { return false }
}
const available = await probe()
async function adminSql(db: string, sql: string) {
  const c = admin(db)
  await c.connect()
  try { await c.query(sql) } finally { await c.end() }
}

const ME: Identity = { osUser: 'alice', hostname: 'PC-A' }
const OTHER: Identity = { osUser: 'bob', hostname: 'PC-B' }
const mine = { identity: ME }
const wide = { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2099-01-01T00:00:00Z') }
const soon = new Date(Date.now() + 60_000).toISOString()

const prompt = (sessionId: string, sidechain: boolean): ParsedLine =>
  ({ kind: 'prompt', sessionId, lineUuid: 'step-0', timestamp: soon, sidechain, keepSidechain: sidechain, text: '指示' })
const reply = (sessionId: string, model: string, input?: unknown): ParsedLine => ({
  kind: 'assistant', sessionId, lineUuid: 'step-1', messageId: 'step-1', timestamp: soon, sidechain: false, model, text: '回應',
  usage: { inputTokens: 1_000_000, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 },
  toolCalls: input === undefined ? [] : [
    { toolUseId: `${sessionId}:0`, name: 'run_command', actionKind: 'test', input },
    { toolUseId: `${sessionId}:1`, name: 'browser_navigate', input: { url: 'https://x.test' } }
  ]
})

describe.skipIf(!available)('Antigravity 查詢（需要 PostgreSQL）', () => {
  let pool: pg.Pool
  const load = (events: ParsedLine[], identity = ME) => ingestBatch(pool, { folderKey: 'p', subagentFile: false, source: 'antigravity', identity }, events)

  beforeAll(async () => {
    await migrate(cfg)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
    await adminSql(cfg.database, `INSERT INTO model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from)
      VALUES ('public-m', 2, 0, 0, 0, '1970-01-01'), ('own-m', 5, 0, 0, 0, '1970-01-01');
      INSERT INTO model_alias (model, priced_as, effective_from) VALUES ('code-name', 'public-m', '1970-01-01'), ('own-m', 'public-m', '1970-01-01'),
        ('dropped', 'public-m', '1970-01-01'), ('dropped', NULL, '1971-01-01')`)
    await load([prompt('main', false), reply('main', 'own-m', { CommandLine: 'pytest -q' })])
    await load([prompt('kid', true), reply('kid', 'code-name'), { kind: 'subagent', sessionId: 'kid', parentSessionId: 'main', agentName: 'research' }])
    await load([reply('x1', 'dropped')])
    await load([prompt('theirs', false), reply('theirs', 'own-m'), { kind: 'subagent', sessionId: 'theirs', parentSessionId: 'main' }], OTHER)
  })
  afterAll(async () => {
    await pool?.end()
    await adminSql('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await adminSql('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
  })

  it('單價對應另列估算、不併入合計；本身有單價者不套對應；取消對應者為未計價', async () => {
    const s = await getTokenStats(pool, wide, mine)
    expect(s.totals).toMatchObject({ costUsd: 5, estimatedCostUsd: 2, estimatedMessages: 1, unpricedMessages: 1, costIncomplete: true, costAvailable: true })
    const mapped = s.byModel.find((m) => m.model === 'code-name')!
    expect(mapped).toMatchObject({ costAvailable: false, estimatedCostUsd: 2, unpricedMessages: 0 })
    expect(fmtCost(mapped)).toMatch(/^—　另估算 .*2.*未併入/)
    const summaries = await listPriceSummaries(pool)
    expect(summaries.find((p) => p.model === 'code-name')).toMatchObject({ current: null, pricedAs: 'public-m' })
    expect(summaries.find((p) => p.model === 'dropped')!.pricedAs).toBeNull()
  })

  it('子 Agent 的指示不算提問；回應與用量照計', async () => {
    const s = await getTokenStats(pool, wide, mine)
    expect(s.bySource).toHaveLength(1)
    expect(s.bySource[0]).toMatchObject({ source: 'antigravity', prompts: 1, messages: 3, sessions: 3, input: 3_000_000 })
    const h = await getHourlyStats(pool, wide, 'UTC', mine)
    expect(h.series.reduce((a, x) => a + x.prompts, 0)).toBe(1)
  })

  it('對話明細：時間軸含指令、瀏覽器工具無輸入；主／子連結只含本人本機', async () => {
    const main = (await getSessionDetail(pool, 'main', mine))!
    expect(main.messages[1].toolCalls!.map((t) => [t.name, t.input])).toEqual([['run_command', 'pytest -q'], ['browser_navigate', null]])
    expect(main.children!.map((c) => c.sessionId)).toEqual(['kid'])
    const kid = (await getSessionDetail(pool, 'kid', mine))!
    expect(kid.session).toMatchObject({ isSubagent: true, agentName: 'research' })
    expect(kid.parent).toMatchObject({ sessionId: 'main' })
    expect(await getSessionDetail(pool, 'theirs', mine)).toBeNull()
    expect((await getSessionDetail(pool, 'theirs', { identity: OTHER }))!.parent).toBeNull()
  })

  it('超過保存期限但尚未清除的指令也不顯示', async () => {
    await adminSql(cfg.database, `UPDATE message SET ts = now() - interval '200 days' WHERE session_id = 'main'`)
    const main = (await getSessionDetail(pool, 'main', mine))!
    expect(main.messages.flatMap((m) => m.toolCalls!.map((t) => t.input))).toEqual([null, null])
  })
})
