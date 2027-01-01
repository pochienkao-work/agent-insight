import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { listMigrations, migrate } from '../src/main/db/migrate'
import { getIdentity, personalScope, setIdentityForTest } from '../src/main/identity'
import { ingestBatch } from '../src/main/ingest/ingest'
import { parseLine } from '../src/main/parser/transcript'
import { getSetting, GLOBAL_SCOPE, setSetting } from '../src/main/settings'

// 身分與來源（spec agent-multisource-20261019：FR-02、FR-03、FR-10）。整合測試需要 PostgreSQL（pnpm db:up）。
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = {
  ...DEFAULT_CONFIG.database,
  database: `cm_id_${suffix}`,
  user: `cm_id_app_${suffix}`,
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

describe('identity 模組', () => {
  it('回傳目前登入者與電腦名稱，且可被測試覆寫', () => {
    const real = getIdentity()
    expect(real.osUser.length).toBeGreaterThan(0)
    expect(real.hostname.length).toBeGreaterThan(0)
    setIdentityForTest({ osUser: 'alice', hostname: 'PC-A' })
    expect(getIdentity()).toEqual({ osUser: 'alice', hostname: 'PC-A' })
    expect(personalScope()).toBe('PC-A/alice')
    setIdentityForTest(null)
    expect(getIdentity()).toEqual(real)
  })
})

describe.skipIf(!available)('舊 schema 升級與身分區隔（需要 PostgreSQL）', () => {
  let app: pg.Pool
  const alice = { osUser: 'alice', hostname: 'PC-A' }
  const bob = { osUser: 'bob', hostname: 'PC-B' }

  beforeAll(async () => {
    // 先停在 003（舊版 schema），灌入舊資料，再升級到最新
    const old = listMigrations().filter((m) => m.version < '004')
    await migrate(cfg, old, alice)
    await adminQuery(
      cfg.database,
      `INSERT INTO project (folder_key, display_path) VALUES ('legacy-proj', 'C:\\old');
       INSERT INTO session (session_id, project_id) SELECT 'legacy-s1', id FROM project;
       INSERT INTO scan_state (file_path, size_bytes, byte_offset) VALUES ('C:\\old\\a.jsonl', 10, 10);
       INSERT INTO app_setting (key, value) VALUES
         ('scan.baselineDoneAt', '"2026-01-01T00:00:00Z"'), ('scan.intervalMinutes', '15'), ('other.global', 'true');`
    )
    await migrate(cfg, listMigrations(), alice)
    app = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
  })

  afterAll(async () => {
    await app?.end()
    await adminQuery('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await adminQuery('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
  })

  it('升級後既有資料補成目前使用者與這台電腦，來源為 claude-code', async () => {
    const p = (await app.query(`SELECT os_user, hostname, source FROM project WHERE folder_key = 'legacy-proj'`)).rows[0]
    const s = (await app.query(`SELECT os_user, hostname, source FROM session WHERE session_id = 'legacy-s1'`)).rows[0]
    const st = (await app.query(`SELECT os_user, hostname, source FROM scan_state`)).rows[0]
    for (const r of [p, s, st]) expect(r).toEqual({ os_user: 'alice', hostname: 'PC-A', source: 'claude-code' })
  })

  it('升級後掃描基準線與間隔屬於個人範圍，其餘設定維持 global', async () => {
    const rows = (await app.query(`SELECT scope, key FROM app_setting ORDER BY key`)).rows
    expect(rows).toEqual([
      { scope: 'global', key: 'other.global' },
      { scope: 'PC-A/alice', key: 'scan.baselineDoneAt' },
      { scope: 'PC-A/alice', key: 'scan.intervalMinutes' }
    ])
    expect(await getSetting(app, 'scan.intervalMinutes', 'PC-A/alice')).toBe(15)
    expect(await getSetting(app, 'scan.intervalMinutes', 'PC-B/bob')).toBeUndefined()
    expect(await getSetting(app, 'other.global', GLOBAL_SCOPE)).toBe(true)
  })

  it('不同使用者／電腦的相同路徑與設定互不覆蓋', async () => {
    const ev = ['{"type":"user","uuid":"u1","sessionId":"sess-a","timestamp":"2026-03-01T00:00:00Z","cwd":"C:\\\\w","message":{"role":"user","content":"hi"}}'].map(parseLine)
    const ev2 = ['{"type":"user","uuid":"u2","sessionId":"sess-b","timestamp":"2026-03-01T00:00:00Z","cwd":"C:\\\\w","message":{"role":"user","content":"hi"}}'].map(parseLine)
    await ingestBatch(app, { folderKey: 'same-folder', subagentFile: false, identity: alice }, ev)
    await ingestBatch(app, { folderKey: 'same-folder', subagentFile: false, identity: bob }, ev2)
    const projects = (await app.query(`SELECT hostname, os_user FROM project WHERE folder_key = 'same-folder' ORDER BY hostname`)).rows
    expect(projects).toEqual([
      { hostname: 'PC-A', os_user: 'alice' },
      { hostname: 'PC-B', os_user: 'bob' }
    ])
    const s = (await app.query(`SELECT session_id, os_user, hostname, source FROM session WHERE session_id IN ('sess-a','sess-b') ORDER BY session_id`)).rows
    expect(s).toEqual([
      { session_id: 'sess-a', os_user: 'alice', hostname: 'PC-A', source: 'claude-code' },
      { session_id: 'sess-b', os_user: 'bob', hostname: 'PC-B', source: 'claude-code' }
    ])

    await setSetting(app, 'scan.intervalMinutes', 5, 'PC-A/alice')
    await setSetting(app, 'scan.intervalMinutes', 30, 'PC-B/bob')
    expect(await getSetting(app, 'scan.intervalMinutes', 'PC-A/alice')).toBe(5)
    expect(await getSetting(app, 'scan.intervalMinutes', 'PC-B/bob')).toBe(30)
  })

  it('同一使用者同一電腦同一來源的相同專案資料夾仍只有一筆（冪等）', async () => {
    const ev = ['{"type":"user","uuid":"u3","sessionId":"sess-c","timestamp":"2026-03-01T00:00:00Z","cwd":"C:\\\\w","message":{"role":"user","content":"hi"}}'].map(parseLine)
    await ingestBatch(app, { folderKey: 'idem-folder', subagentFile: false, identity: alice }, ev)
    await ingestBatch(app, { folderKey: 'idem-folder', subagentFile: false, identity: alice }, ev)
    const n = (await app.query(`SELECT count(*)::int AS n FROM project WHERE folder_key = 'idem-folder'`)).rows[0].n
    expect(n).toBe(1)
  })

  it('scan_state 以（電腦、帳號、路徑）為主鍵，不同使用者可有相同路徑', async () => {
    const ins = (h: string, u: string) =>
      app.query(`INSERT INTO scan_state (hostname, os_user, file_path) VALUES ($1, $2, 'C:\\shared\\x.jsonl')`, [h, u])
    await ins('PC-A', 'alice')
    await ins('PC-B', 'bob')
    await expect(ins('PC-A', 'alice')).rejects.toThrow(/duplicate key/)
  })

  it('migration 清單包含 004 且已全部套用', async () => {
    const done = (await adminQuery(cfg.database, `SELECT version FROM schema_migrations ORDER BY version`)).map((r) => r.version)
    expect(done).toEqual(listMigrations().map((m) => m.version))
    expect(done).toContain('004_identity_source')
  })
})
