import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { getIdentity } from '../src/main/identity'
import { migrate } from '../src/main/db/migrate'
import { getOverview } from '../src/main/queries/overview'
import { listSessions, searchMessages } from '../src/main/queries/sessions'
import { getHourlyStats, getProjectStats, getSkillStats, getTokenStats } from '../src/main/queries/stats'

// 效能量測：預設略過。執行方式：CM_PERF=1 CM_PERF_ROWS=300000 pnpm exec vitest run tests/perf.test.ts
const enabled = process.env.CM_PERF === '1'
const ROWS = Number(process.env.CM_PERF_ROWS ?? 300_000)

// 查詢只看目前登入者的資料，假資料也要以目前身分寫入
const me = (({ osUser, hostname }) => ({ osUser: osUser.replace(/'/g, "''"), hostname: hostname.replace(/'/g, "''") }))(getIdentity())
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_perf_${suffix}`, user: `cm_perf_app_${suffix}`, password: 'test-only-password' }

async function adminSql(db: string, sql: string) {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: db })
  await c.connect()
  try { await c.query(sql) } finally { await c.end() }
}

describe.skipIf(!enabled)(`大量資料效能（${ROWS.toLocaleString()} 則訊息，假資料）`, () => {
  let pool: pg.Pool
  const timings: Record<string, number> = {}
  const time = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = performance.now()
    const r = await fn()
    timings[name] = Math.round(performance.now() - t0)
    return r
  }
  const all = { from: new Date(0), to: new Date('2100-01-01T00:00:00Z') }

  beforeAll(async () => {
    await migrate(cfg)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
    const t0 = performance.now()
    await adminSql(cfg.database, `
      INSERT INTO project (folder_key, display_path, os_user, hostname) SELECT 'proj-' || g, 'C:\\p' || g, '${me.osUser}', '${me.hostname}' FROM generate_series(1, 20) g;
      INSERT INTO session (session_id, project_id, first_ts, last_ts, os_user, hostname)
        SELECT 's' || g, 1 + (g % 20), timestamptz '2026-01-01', timestamptz '2026-02-01', '${me.osUser}', '${me.hostname}' FROM generate_series(1, 3000) g;
      INSERT INTO message (session_id, external_id, role, ts, model, skill)
        SELECT 's' || (1 + g % 3000), 'm' || g,
               CASE WHEN g % 4 = 0 THEN 'user' ELSE 'assistant' END,
               timestamptz '2026-01-01' + (g * interval '9 seconds'),
               CASE WHEN g % 4 = 0 THEN NULL WHEN g % 3 = 0 THEN 'model-a' ELSE 'model-b' END,
               CASE WHEN g % 4 = 0 THEN NULL WHEN g % 5 = 0 THEN 'dev-pilot' WHEN g % 7 = 0 THEN 'brainstorm' END
        FROM generate_series(1, ${ROWS}) g;
      INSERT INTO usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens)
        SELECT id, 100 + id % 50, 200 + id % 70, 300, 400 FROM message WHERE role = 'assistant';
      INSERT INTO message_part (message_id, line_uuid, content)
        SELECT id, 'l' || id, '這是第 ' || id || ' 則訊息，內容包含用量統計與專案說明，編號關鍵詞' || (id % 1000) FROM message;
      INSERT INTO model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from)
        VALUES ('model-a', 3, 15, 3.75, 0.3, '1970-01-01'), ('model-a', 4, 20, 5, 0.4, '2026-01-20'), ('model-b', 1, 5, 1.25, 0.1, '1970-01-01');
      ANALYZE;`)
    timings['(灌入假資料)'] = Math.round(performance.now() - t0)
  }, 600_000)

  afterAll(async () => {
    process.stderr.write(`PERF ${JSON.stringify(timings)}\n`)
    await pool?.end()
    await adminSql('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await adminSql('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
  })

  it('統計查詢（全部期間）在可接受時間內完成', async () => {
    const t = await time('token 與費用（全部）', () => getTokenStats(pool, all))
    await time('專案統計（全部）', () => getProjectStats(pool, all))
    await time('SKILL 統計（全部）', () => getSkillStats(pool, all))
    await time('每小時統計（全部）', () => getHourlyStats(pool, all, 'Asia/Taipei'))
    await time('最近 session 清單', () => listSessions(pool, { limit: 50 }))
    expect(t.totals.messages).toBeGreaterThan(0)
    for (const k of ['token 與費用（全部）', '專案統計（全部）', 'SKILL 統計（全部）', '每小時統計（全部）']) {
      expect(timings[k], k).toBeLessThan(5000)
    }
  })

  it('總覽（今日）很快', async () => {
    await time('今日總覽', () => getOverview(pool, new Date('2026-01-10T12:00:00Z'), 'Asia/Taipei'))
    expect(timings['今日總覽']).toBeLessThan(3000)
  })

  it('全文關鍵字搜尋（pg_trgm）在可接受時間內完成', async () => {
    const rare = await time('搜尋：罕見關鍵字', () => searchMessages(pool, { q: '編號關鍵詞777', limit: 20 }))
    const common = await time('搜尋：常見關鍵字（命中大量）', () => searchMessages(pool, { q: '用量統計', limit: 20 }))
    await time('搜尋：兩字關鍵字', () => searchMessages(pool, { q: '統計', limit: 20 }))
    expect(rare.total).toBeGreaterThan(0)
    expect(common.total).toBeGreaterThan(1000)
    expect(timings['搜尋：罕見關鍵字']).toBeLessThan(3000)
    expect(timings['搜尋：常見關鍵字（命中大量）']).toBeLessThan(8000)
  })
})
