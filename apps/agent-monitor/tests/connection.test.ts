import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, loadConfig, markConfigFileSaved, type AppConfig, type DbConfig } from '../src/main/config'
import {
  applyConnectionInput, describeConnectError, nextPreviousLocal, saveConnectionToFile, testConnection, toConnectionView, validateConnectionInput
} from '../src/main/connection'
import { listMigrations, migrate } from '../src/main/db/migrate'
import { checkSchema, DatabaseService, effectiveMigrateMode, isConnectionError, type SchemaCheck } from '../src/main/db/service'
import { ValidationError } from '../src/main/prices'

const good = { host: 'db.company.internal', port: 5432, database: 'agent_monitor', user: 'am_user', password: 'pw-1' }
const sharedCfg: DbConfig = { ...DEFAULT_CONFIG.database, host: 'db.company.internal' }
const clone = (): AppConfig => structuredClone(DEFAULT_CONFIG)

describe('連線設定驗證（FR-12）', () => {
  it('接受有效設定；密碼省略時為 undefined（沿用目前密碼）', () => {
    expect(validateConnectionInput({ ...good, password: '' }).password).toBeUndefined()
    expect(validateConnectionInput(good)).toMatchObject({ host: 'db.company.internal', port: 5432, password: 'pw-1' })
    expect(validateConnectionInput({ ...good, host: ' localhost ', migrate: 'never' })).toMatchObject({ host: 'localhost', migrate: 'never' })
  })

  it('拒絕無效的主機、連接埠、名稱與 migration 模式', () => {
    for (const bad of [
      { host: '' }, { host: 'a b' }, { host: 'x/y' }, { host: 'u@h' }, { host: 'h'.repeat(300) },
      { port: 0 }, { port: 70000 }, { port: 5432.5 }, { port: '5432' },
      { database: '' }, { database: 'bad name' }, { database: 'x'.repeat(64) }, { database: 'a;drop' },
      { user: '' }, { user: 'u"x' }, { migrate: 'sometimes' }, { password: 'p'.repeat(201) }
    ]) {
      expect(() => validateConnectionInput({ ...good, ...bad }), JSON.stringify(bad)).toThrow(ValidationError)
    }
    expect(() => validateConnectionInput(null)).toThrow(ValidationError)
  })

  it('套用設定：沿用管理帳號與未輸入的密碼；migrate 未指定則清除明確設定', () => {
    const cur: DbConfig = { ...DEFAULT_CONFIG.database, migrate: 'auto' }
    const next = applyConnectionInput(cur, validateConnectionInput({ ...good, password: '' }))
    expect(next).toMatchObject({ host: good.host, user: good.user, password: cur.password, adminUser: cur.adminUser, adminPassword: cur.adminPassword })
    expect(next.migrate).toBeUndefined()
    expect(applyConnectionInput(cur, validateConnectionInput({ ...good, migrate: 'never' })).migrate).toBe('never')
  })

  it('migration 模式：未指定時本機 auto、共用庫 never；明確指定優先', () => {
    expect(effectiveMigrateMode({ host: '127.0.0.1' })).toBe('auto')
    expect(effectiveMigrateMode({ host: 'localhost' })).toBe('auto')
    expect(effectiveMigrateMode({ host: 'db.company.internal' })).toBe('never')
    expect(effectiveMigrateMode({ host: 'db.company.internal', migrate: 'auto' })).toBe('auto')
    expect(effectiveMigrateMode({ host: '::1', migrate: 'never' })).toBe('never')
  })

  it('畫面用的連線摘要不含密碼，並標示本機／共用與遮罩', () => {
    const c = clone()
    const local = toConnectionView(c, 'cfg.json')
    expect(local).toMatchObject({ mode: 'local', maskingActive: false, migrate: 'auto', migrateExplicit: false, hasPassword: true })
    expect(JSON.stringify(local)).not.toContain(DEFAULT_CONFIG.database.password)
    c.database.host = 'db.company.internal'
    expect(toConnectionView(c, 'cfg.json')).toMatchObject({ mode: 'shared', maskingActive: true, migrate: 'never' })
  })
})

describe('設定檔儲存', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cm-conn-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('只更新 database 與 previousLocal，其餘內容保留；密碼寫入檔案但可再讀回', () => {
    const p = join(dir, 'a', 'config.json')
    saveConnectionToFile(p, { ...DEFAULT_CONFIG.database }, null) // 目錄不存在時自動建立
    writeFileSync(p, JSON.stringify({ scan: { intervalMinutes: 30 }, database: { host: 'old' }, custom: { keep: true } }))
    const prev = { host: '127.0.0.1', port: 5433, database: 'agent_monitor', user: 'cm_app', password: 'local-pw' }
    saveConnectionToFile(p, { ...sharedCfg, user: 'am_user', password: 'pw-2', migrate: 'never' }, prev)
    const raw = JSON.parse(readFileSync(p, 'utf-8'))
    expect(raw.scan).toEqual({ intervalMinutes: 30 })
    expect(raw.custom).toEqual({ keep: true })
    expect(raw.database).toMatchObject({ host: 'db.company.internal', user: 'am_user', password: 'pw-2', migrate: 'never' })
    expect(existsSync(p + '.tmp')).toBe(false)
    const loaded = loadConfig(p)
    expect(loaded.config.database).toMatchObject({ host: 'db.company.internal', migrate: 'never' })
    expect(loaded.config.previousLocal).toEqual(prev)
    expect(loaded.config.scan.intervalMinutes).toBe(30)

    saveConnectionToFile(p, { ...DEFAULT_CONFIG.database }, null) // 回到本機：清除遷移來源
    expect(JSON.parse(readFileSync(p, 'utf-8')).previousLocal).toBeUndefined()
  })

  it('既有設定檔無法解析時不覆蓋', () => {
    const p = join(dir, 'broken.json')
    writeFileSync(p, '{壞掉')
    expect(() => saveConnectionToFile(p, { ...DEFAULT_CONFIG.database })).toThrow(/無法解析/)
    expect(readFileSync(p, 'utf-8')).toBe('{壞掉')
  })

  it('從本機切到共用庫時記下舊的本機連線；回本機時清除；共用換共用時沿用', () => {
    const c = clone()
    expect(nextPreviousLocal(c, sharedCfg)).toMatchObject({ host: '127.0.0.1', port: 5433, user: 'cm_app' })
    expect(nextPreviousLocal(c, { ...DEFAULT_CONFIG.database, host: 'localhost' })).toBeNull()
    const shared = clone()
    shared.database.host = 'db1'
    shared.previousLocal = { host: '127.0.0.1', port: 5433, database: 'x', user: 'u', password: 'p' }
    expect(nextPreviousLocal(shared, { ...shared.database, host: 'db2' })).toBe(shared.previousLocal)
  })

  it('設定檔的 migrate 值不合法時警告並忽略', () => {
    const p = join(dir, 'bad-migrate.json')
    writeFileSync(p, JSON.stringify({ database: { migrate: 'maybe' } }))
    const r = loadConfig(p)
    expect(r.config.database.migrate).toBeUndefined()
    expect(r.warnings.join()).toMatch(/migrate/)
  })
})

describe('連線錯誤判斷', () => {
  it('連不上或中斷視為連線錯誤，SQL 錯誤不是', () => {
    for (const e of [{ code: 'ECONNREFUSED' }, { code: 'ETIMEDOUT' }, { code: '57P01' }, { code: '08006' }, { message: 'Connection terminated unexpectedly' }, { message: 'timeout exceeded when trying to connect' }])
      expect(isConnectionError(e), JSON.stringify(e)).toBe(true)
    for (const e of [{ code: '23505' }, { code: '42P01' }, { message: 'syntax error' }, undefined]) expect(isConnectionError(e)).toBe(false)
  })

  it('錯誤說明不含密碼', () => {
    expect(describeConnectError({ code: '28P01' })).toBe('帳號或密碼錯誤')
    expect(describeConnectError({ message: 'bad password=hunter2 here' })).not.toContain('hunter2')
  })
})

describe('DatabaseService：共用庫版本檢查、重新設定、中斷恢復', () => {
  const fakePool = () => ({ connect: async () => ({ query: async () => ({}), release: () => {} }), end: async () => {} }) as any
  const noSleep = { sleep: async () => {} }
  const mk = (cfg: DbConfig, check: SchemaCheck, calls: { migrate: number; check: number } = { migrate: 0, check: 0 }) => ({
    calls,
    svc: new DatabaseService(cfg, noSleep, {
      migrate: async () => { calls.migrate++ },
      createPool: fakePool,
      checkSchema: async () => { calls.check++; return check }
    })
  })

  it('本機資料庫（auto）：版本已是最新時只用應用帳號，不動用管理帳號', async () => {
    const { svc, calls } = mk(DEFAULT_CONFIG.database, { status: 'ok', missing: [], unknown: [] })
    await svc.start()
    expect(calls).toEqual({ migrate: 0, check: 1 })
    expect(svc.state).toMatchObject({ status: 'ready', shared: false, schema: 'ok' })
    expect(svc.canWrite()).toBe(true)
  })

  it('本機資料庫（auto）：版本較舊時才以管理帳號套用 migration', async () => {
    const { svc, calls } = mk(DEFAULT_CONFIG.database, { status: 'older', missing: ['005_default_prices'], unknown: [] })
    await svc.start()
    expect(calls.migrate).toBe(1)
    expect(svc.state.status).toBe('ready')
  })

  it('本機資料庫（auto）：應用帳號探測失敗（帳號或資料庫尚未建立）時交給管理帳號 migration', async () => {
    const calls = { migrate: 0 }
    const svc = new DatabaseService(DEFAULT_CONFIG.database, noSleep, {
      migrate: async () => { calls.migrate++ },
      createPool: fakePool,
      checkSchema: async () => { throw Object.assign(new Error('x'), { code: '28P01' }) }
    })
    await svc.start()
    expect(calls.migrate).toBe(1)
  })

  it('管理帳號登入失敗時，錯誤訊息標明是管理帳號並說明處理方式', async () => {
    const svc = new DatabaseService(DEFAULT_CONFIG.database, { retries: 0, ...noSleep }, {
      migrate: async () => { throw Object.assign(new Error('password authentication failed for user "cm_admin"'), { code: '28P01' }) },
      createPool: fakePool,
      checkSchema: async () => ({ status: 'older', missing: ['001'], unknown: [] })
    })
    await svc.start()
    expect(svc.state.status).toBe('unavailable')
    expect(svc.state.message).toMatch(/管理帳號 cm_admin 無法登入/)
    expect(svc.state.message).toMatch(/migration 模式/)
  })

  it('共用庫預設不套用 migration，只檢查版本；版本一致就緒', async () => {
    const { svc, calls } = mk(sharedCfg, { status: 'ok', missing: [], unknown: [] })
    await svc.start()
    expect(calls).toEqual({ migrate: 0, check: 1 })
    expect(svc.state).toMatchObject({ status: 'ready', shared: true, schema: 'ok', readOnly: false })
  })

  it('共用庫版本較舊：不重試、進入 unavailable，訊息要求管理者升級', async () => {
    const { svc, calls } = mk(sharedCfg, { status: 'older', missing: ['005_default_prices'], unknown: [] })
    await svc.start()
    expect(calls.check).toBe(1) // 沒有重試 3 次
    expect(svc.state.status).toBe('unavailable')
    expect(svc.state.schema).toBe('older')
    expect(svc.state.message).toMatch(/管理者升級/)
    expect(svc.isReady()).toBe(false)
  })

  it('共用庫版本較新：可讀取但不寫入', async () => {
    const { svc } = mk(sharedCfg, { status: 'newer', missing: [], unknown: ['099_future'] })
    await svc.start()
    expect(svc.state).toMatchObject({ status: 'ready', schema: 'newer', readOnly: true })
    expect(svc.isReady()).toBe(true)
    expect(svc.canWrite()).toBe(false)
    expect(svc.state.message).toMatch(/只能讀取/)
  })

  it('明確指定 migrate=auto 的共用庫：版本較舊時才套用 migration', async () => {
    const { svc, calls } = mk({ ...sharedCfg, migrate: 'auto' }, { status: 'older', missing: ['005_default_prices'], unknown: [] })
    await svc.start()
    expect(calls.migrate).toBe(1)
  })

  it('重新設定：關閉舊連線、改用新設定、狀態反映本機／共用', async () => {
    const { svc } = mk(DEFAULT_CONFIG.database, { status: 'ok', missing: [], unknown: [] })
    await svc.start()
    expect(svc.isShared).toBe(false)
    await svc.reconfigure(sharedCfg)
    expect(svc.config.host).toBe('db.company.internal')
    expect(svc.state).toMatchObject({ status: 'ready', shared: true })
  })

  it('失敗的是舊連線池（掃描途中剛重新設定連線）時，不會誤關新的連線池', async () => {
    const mkPool = () => ({ connect: async () => ({ query: async () => ({}), release: () => {} }), end: async () => {} }) as any
    const svc = new DatabaseService(DEFAULT_CONFIG.database, noSleep, { migrate: async () => {}, createPool: mkPool })
    await svc.start()
    const oldPool = svc.getPool()
    await svc.reconfigure({ ...DEFAULT_CONFIG.database, database: 'other' })
    expect(svc.isReady()).toBe(true)
    await svc.markUnavailable('Connection terminated unexpectedly', oldPool) // 舊連線池的失敗
    expect(svc.isReady()).toBe(true)
    await svc.markUnavailable('Connection terminated unexpectedly', svc.getPool()) // 目前連線池的失敗才有效
    expect(svc.state.status).toBe('unavailable')
  })

  it('連線中斷後標為 unavailable，之後可重新連線恢復（離線補收的前提）', async () => {
    let ended = 0
    const svc = new DatabaseService(DEFAULT_CONFIG.database, noSleep, {
      migrate: async () => {},
      createPool: () => ({ connect: async () => ({ query: async () => ({}), release: () => {} }), end: async () => { ended++ } }) as any,
      checkSchema: async () => ({ status: 'ok', missing: [], unknown: [] })
    })
    await svc.start()
    expect(svc.isReady()).toBe(true)
    await svc.markUnavailable(new Error('Connection terminated unexpectedly'))
    expect(svc.state).toMatchObject({ status: 'unavailable', message: 'Connection terminated unexpectedly' })
    expect(svc.isReady()).toBe(false)
    expect(ended).toBe(1)
    await svc.start()
    expect(svc.isReady()).toBe(true)
  })
})

// ---- 真實 PostgreSQL ----
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_cn_${suffix}`, user: `cm_cn_app_${suffix}`, password: 'test-only-password' }
const emptyDb = `cm_cn_empty_${suffix}`
async function probe(): Promise<boolean> {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: 'postgres', connectionTimeoutMillis: 2000 })
  try { await c.connect(); await c.end(); return true } catch { return false }
}
const available = await probe()
async function adminSql(db: string, sql: string) {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: db })
  await c.connect()
  try { return (await c.query(sql)).rows } finally { await c.end() }
}

describe.skipIf(!available)('版本檢查與測試連線（需要 PostgreSQL）', () => {
  let app: pg.Pool
  const input = (over: Record<string, unknown> = {}) =>
    validateConnectionInput({ host: cfg.host, port: cfg.port, database: cfg.database, user: cfg.user, password: cfg.password, ...over })

  beforeAll(async () => {
    await migrate(cfg, listMigrations().filter((m) => m.version < '004')) // 先停在舊版
    app = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
    await adminSql('postgres', `CREATE DATABASE "${emptyDb}"`)
    await adminSql('postgres', `GRANT CONNECT ON DATABASE "${emptyDb}" TO "${cfg.user}"`)
  })
  afterAll(async () => {
    await app?.end()
    await adminSql('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await adminSql('postgres', `DROP DATABASE IF EXISTS "${emptyDb}" WITH (FORCE)`)
    await adminSql('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
  })

  it('checkSchema：舊版 → older（列出缺少的 migration）；升級後 → ok；多出未知版本 → newer', async () => {
    const old = await checkSchema(app)
    expect(old.status).toBe('older')
    expect(old.missing).toEqual(['004_identity_source', '005_default_prices', '006_claude_model_prices', '007_tool_call_action_kind', '008_antigravity_source', '009_tool_detail_and_pricing'])
    await migrate(cfg)
    expect((await checkSchema(app)).status).toBe('ok')
    await adminSql(cfg.database, `INSERT INTO schema_migrations (version) VALUES ('099_future')`)
    const newer = await checkSchema(app)
    expect(newer).toMatchObject({ status: 'newer', unknown: ['099_future'] })
    await adminSql(cfg.database, `DELETE FROM schema_migrations WHERE version = '099_future'`)
  })

  it('測試連線：成功回報版本一致、不寫入任何資料', async () => {
    const r = await testConnection(cfg, input())
    expect(r).toMatchObject({ ok: true, mode: 'local', schema: 'ok' })
    expect((await adminSql(cfg.database, 'SELECT count(*)::int AS n FROM project'))[0].n).toBe(0)
  })

  it('測試連線：密碼錯誤、連不上、資料庫不存在都回報失敗，訊息不含密碼', async () => {
    const wrongPw = await testConnection(cfg, input({ password: 'definitely-wrong-pw' }))
    expect(wrongPw).toMatchObject({ ok: false })
    expect(wrongPw.message).not.toContain('definitely-wrong-pw')
    expect((await testConnection(cfg, input({ port: 1 }))).ok).toBe(false)
    expect((await testConnection(cfg, input({ database: 'no_such_db_xyz' }))).message).toMatch(/資料庫不存在/)
  })

  it('測試連線：空的資料庫回報 empty（本機會自動初始化、共用庫需管理者）', async () => {
    const r = await testConnection(cfg, input({ database: emptyDb }))
    expect(r).toMatchObject({ ok: true, schema: 'empty', mode: 'local' })
    expect(r.message).toMatch(/自動建立/)
  })

  it('測試連線：需要初始化／升級但管理帳號無法登入時回報失敗；版本一致時不要求管理帳號', async () => {
    const badAdmin = { ...cfg, adminPassword: 'wrong-admin-pw' }
    const empty = await testConnection(badAdmin, input({ database: emptyDb }))
    expect(empty.ok).toBe(false)
    expect(empty.message).toMatch(/管理帳號/)
    expect(empty.message).not.toContain('wrong-admin-pw')
    // 此時資料庫已是最新版：不需要管理帳號
    expect(await testConnection(badAdmin, input())).toMatchObject({ ok: true, schema: 'ok' })
  })

  it('真實資料庫上的 DatabaseService（共用庫模式 never）：版本一致可用；缺 migration 則拒絕', async () => {
    const shared: DbConfig = { ...cfg, migrate: 'never' }
    const ok = new DatabaseService(shared, { retries: 0 })
    await ok.start()
    expect(ok.state).toMatchObject({ status: 'ready', schema: 'ok' })
    await ok.stop()
    await adminSql(cfg.database, `DELETE FROM schema_migrations WHERE version = '005_default_prices'`)
    const old = new DatabaseService(shared, { retries: 0 })
    await old.start()
    expect(old.state).toMatchObject({ status: 'unavailable', schema: 'older' })
    await old.stop()
    await adminSql(cfg.database, `INSERT INTO schema_migrations (version) VALUES ('005_default_prices')`)
  })
})

describe('儲存連線後更新設定檔狀態', () => {
  it('移除「找不到設定檔」與 database 欄位警告並改為 file；其他警告保留', () => {
    const loaded = loadConfig(join(tmpdir(), `no-such-${randomBytes(4).toString('hex')}`, 'config.json'))
    expect(loaded.source).toBe('default')
    expect(loaded.warnings.join()).toMatch(/找不到設定檔/)
    loaded.warnings.push('設定值 database.port 型別不正確，改用預設值。', 'scan.intervalMinutes 必須介於 1 與 1440，改用預設值。')
    markConfigFileSaved(loaded)
    expect(loaded.source).toBe('file')
    expect(loaded.warnings).toEqual(['scan.intervalMinutes 必須介於 1 與 1440，改用預設值。'])
  })
})
