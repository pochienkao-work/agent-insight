import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { listMigrations, migrate } from '../src/main/db/migrate'
import { DbUnavailableError, withRetry } from '../src/main/db/retry'
import { DatabaseService } from '../src/main/db/service'

// 整合測試：需要開發用 PostgreSQL（pnpm db:up）。連不上時整組略過。
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = {
  ...DEFAULT_CONFIG.database,
  database: `cm_test_${suffix}`,
  user: `cm_test_app_${suffix}`,
  password: 'test-only-password'
}

async function probe(): Promise<boolean> {
  const c = new pg.Client({
    host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword,
    database: 'postgres', connectionTimeoutMillis: 2000
  })
  try {
    await c.connect()
    await c.end()
    return true
  } catch {
    return false
  }
}
const available = await probe()

async function adminQuery<T = any>(db: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: db })
  await c.connect()
  try {
    return (await c.query(sql, params)).rows
  } finally {
    await c.end()
  }
}

describe.skipIf(!available)('migration 與低權限帳號（需要 PostgreSQL）', () => {
  let app: pg.Pool

  beforeAll(async () => {
    await migrate(cfg)
    app = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
  })

  afterAll(async () => {
    await app?.end()
    await adminQuery('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await adminQuery('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
  })

  it('建立所有資料表，且不含 Embedding 相關欄位', async () => {
    const tables = await adminQuery(
      cfg.database,
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`
    )
    expect(tables.map((t) => t.table_name)).toEqual(
      [
        'app_setting', 'message', 'message_part', 'model_alias', 'model_price', 'project', 'retention_setting',
        'scan_state', 'schema_migrations', 'session', 'tool_call', 'usage'
      ]
    )
    const cols = await adminQuery(
      cfg.database,
      `SELECT column_name, udt_name FROM information_schema.columns WHERE table_schema = 'public'`
    )
    expect(cols.some((c) => /embed/i.test(c.column_name) || c.udt_name === 'vector')).toBe(false)
  })

  it('重複執行 migration 不報錯，也不重複套用', async () => {
    const again = await migrate(cfg)
    expect(again.applied).toEqual([])
    expect(again.current).toEqual(listMigrations().map((m) => m.version))
  })

  it('匯入 Claude 官方預設單價，包含快取讀寫費率', async () => {
    const prices = await adminQuery<{ model: string; input: number; output: number; cacheWrite: number; cacheRead: number }>(
      cfg.database,
      `SELECT model, input_per_mtok::float AS input, output_per_mtok::float AS output,
              cache_write_per_mtok::float AS "cacheWrite", cache_read_per_mtok::float AS "cacheRead"
       FROM model_price
       WHERE model IN ('claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5')
       ORDER BY model`
    )
    expect(prices).toEqual([
      { model: 'claude-haiku-5-5', input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
      { model: 'claude-opus-5-5', input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
      { model: 'claude-sonnet-5-5', input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 }
    ])
  })

  it('pg_trgm 擴充已建立', async () => {
    const ext = await adminQuery(cfg.database, `SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'`)
    expect(ext.length).toBe(1)
  })

  it('專用帳號不是超級使用者，也不能建立資料庫或角色', async () => {
    const [role] = await adminQuery(
      'postgres',
      `SELECT rolsuper, rolcreatedb, rolcreaterole, rolcanlogin FROM pg_roles WHERE rolname = $1`,
      [cfg.user]
    )
    expect(role).toEqual({ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolcanlogin: true })
  })

  it('專用帳號可讀寫應用資料表，但不能建立資料表或改動 migration 紀錄', async () => {
    await app.query(`INSERT INTO project (folder_key, display_path, os_user, hostname) VALUES ('p1', 'C:\\demo', 'u', 'h')`)
    const r = await app.query(`SELECT folder_key FROM project`)
    expect(r.rows[0].folder_key).toBe('p1')

    await expect(app.query('CREATE TABLE hack (id int)')).rejects.toThrow(/permission denied/)
    await expect(app.query(`DELETE FROM schema_migrations`)).rejects.toThrow(/permission denied/)
    await expect(app.query(`DROP TABLE project`)).rejects.toThrow(/must be owner/)
  })

  it('去重約束：同一 session 的同一個 message.id 只能有一筆', async () => {
    const [{ id }] = (await app.query(`SELECT id FROM project WHERE folder_key = 'p1'`)).rows
    await app.query(`INSERT INTO session (session_id, project_id, os_user, hostname) VALUES ('s1', $1, 'u', 'h')`, [id])
    const ins = `INSERT INTO message (session_id, external_id, role, ts) VALUES ('s1', 'msg-1', 'assistant', now())`
    await app.query(ins)
    await expect(app.query(ins)).rejects.toThrow(/duplicate key/)
    // 以 ON CONFLICT DO NOTHING 寫入則為冪等
    const again = await app.query(`${ins} ON CONFLICT (session_id, external_id) DO NOTHING`)
    expect(again.rowCount).toBe(0)
  })

  it('source 欄位預設為 claude-code', async () => {
    const r = await app.query(`SELECT source FROM message WHERE external_id = 'msg-1'`)
    expect(r.rows[0].source).toBe('claude-code')
  })

  it('中文關鍵字可透過 pg_trgm 索引搜尋', async () => {
    const m = (await app.query(`SELECT id FROM message WHERE external_id = 'msg-1'`)).rows[0].id
    await app.query(`INSERT INTO message_part (message_id, line_uuid, content) VALUES ($1, 'l1', '今天要統計本週的用量')`, [m])
    await app.query(`INSERT INTO message_part (message_id, line_uuid, content) VALUES ($1, 'l1', '重複寫入') ON CONFLICT DO NOTHING`, [m])
    const hit = await app.query(`SELECT content FROM message_part WHERE content ILIKE '%統計%'`)
    expect(hit.rows.map((r) => r.content)).toEqual(['今天要統計本週的用量'])
  })
})

describe('withRetry（連線重試）', () => {
  const noSleep = async () => {}

  it('首次成功時只嘗試一次', async () => {
    let calls = 0
    await withRetry(async () => { calls++ }, { sleep: noSleep })
    expect(calls).toBe(1)
  })

  it('失敗後重試，第 3 次重試成功即停止', async () => {
    let calls = 0
    const attempts: number[] = []
    await withRetry(
      async () => { if (++calls < 4) throw new Error('down') },
      { sleep: noSleep, onAttempt: (n) => attempts.push(n) }
    )
    expect(calls).toBe(4)
    expect(attempts).toEqual([1, 2, 3, 4])
  })

  it('首次失敗後最多重試 3 次（共 4 次嘗試），仍失敗則丟出 DbUnavailableError', async () => {
    let calls = 0
    const err = await withRetry(async () => { calls++; throw new Error('refused') }, { sleep: noSleep }).catch((e) => e)
    expect(calls).toBe(4)
    expect(err).toBeInstanceOf(DbUnavailableError)
    expect(err.attempts).toBe(4)
    expect(err.message).toContain('refused')
  })
})

describe('DatabaseService 狀態', () => {
  const fakePool = () => ({ connect: async () => ({ query: async () => ({}), release: () => {} }), end: async () => {} }) as any

  it('連不上時進入 unavailable，手動重試後可恢復', async () => {
    let up = false
    const svc = new DatabaseService(DEFAULT_CONFIG.database, { sleep: async () => {} }, {
      migrate: async () => { if (!up) throw new Error('ECONNREFUSED') },
      createPool: fakePool
    })
    const states: string[] = []
    svc.onChange((s) => states.push(s.status))

    await svc.start()
    expect(svc.state.status).toBe('unavailable')
    expect(svc.state.maxAttempts).toBe(4)
    expect(svc.state.message).toContain('ECONNREFUSED')
    expect(svc.isReady()).toBe(false)
    expect(() => svc.getPool()).toThrow()

    up = true
    await svc.start()
    expect(svc.state.status).toBe('ready')
    expect(svc.isReady()).toBe(true)
    expect(states).toContain('connecting')
  })

  it('同時多次呼叫 start 只會執行一次連線流程', async () => {
    let migrations = 0
    const svc = new DatabaseService(DEFAULT_CONFIG.database, { sleep: async () => {} }, {
      migrate: async () => { migrations++ },
      createPool: fakePool
    })
    await Promise.all([svc.start(), svc.start(), svc.start()])
    expect(migrations).toBe(1)
  })
})
