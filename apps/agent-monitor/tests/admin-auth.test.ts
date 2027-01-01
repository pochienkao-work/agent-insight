import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  AdminLockedError,
  changeAdminPassword,
  DEFAULT_ADMIN_PASSWORD,
  hashPassword,
  resetAdminThrottleForTest,
  validateNewPassword,
  verifyAdminPassword,
  verifyHash
} from '../src/main/admin-auth'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import { ValidationError } from '../src/main/prices'
import { GLOBAL_SCOPE, getSetting, SETTING_KEYS } from '../src/main/settings'

const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_adm_${suffix}`, user: `cm_adm_app_${suffix}`, password: 'test-only-password' }
async function adminSql(db: string, sql: string) {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: db, connectionTimeoutMillis: 2000 })
  await c.connect()
  try { await c.query(sql) } finally { await c.end() }
}
const available = await adminSql('postgres', 'SELECT 1').then(() => true, () => false)

beforeEach(() => resetAdminThrottleForTest())

describe('雜湊與驗證規則', () => {
  it('雜湊含隨機 salt，不含明文，且可驗證', () => {
    const a = hashPassword('secret-1')
    const b = hashPassword('secret-1')
    expect(a).not.toBe(b)
    expect(a).not.toContain('secret-1')
    expect(verifyHash('secret-1', a)).toBe(true)
    expect(verifyHash('secret-2', a)).toBe(false)
    expect(verifyHash('x', 'not-a-hash')).toBe(false)
    expect(verifyHash('x', undefined)).toBe(false)
  })

  it('新密碼：長度 4~128、不得與目前密碼相同', () => {
    expect(validateNewPassword('abcd', 'old')).toBe('abcd')
    expect(() => validateNewPassword('abc', 'old')).toThrow(ValidationError)
    expect(() => validateNewPassword('x'.repeat(129), 'old')).toThrow(ValidationError)
    expect(() => validateNewPassword(123, 'old')).toThrow(ValidationError)
    expect(() => validateNewPassword('same-pw', 'same-pw')).toThrow(/相同/)
  })
})

describe('資料庫未就緒（db = null）', () => {
  it('只接受預設密碼', async () => {
    expect(await verifyAdminPassword(null, DEFAULT_ADMIN_PASSWORD)).toBe(true)
    expect(await verifyAdminPassword(null, 'wrong')).toBe(false)
    expect(await verifyAdminPassword(null, '')).toBe(false)
    expect(await verifyAdminPassword(null, undefined)).toBe(false)
  })

  it('連續失敗 5 次後暫時鎖定，逾時後恢復；成功會歸零失敗次數', async () => {
    const t0 = 1_000_000
    for (let i = 0; i < 4; i++) expect(await verifyAdminPassword(null, 'bad', t0)).toBe(false)
    expect(await verifyAdminPassword(null, DEFAULT_ADMIN_PASSWORD, t0)).toBe(true) // 歸零
    for (let i = 0; i < 5; i++) await verifyAdminPassword(null, 'bad', t0)
    await expect(verifyAdminPassword(null, DEFAULT_ADMIN_PASSWORD, t0 + 1000)).rejects.toBeInstanceOf(AdminLockedError)
    expect(await verifyAdminPassword(null, DEFAULT_ADMIN_PASSWORD, t0 + 31_000)).toBe(true)
  })
})

describe.skipIf(!available)('管理者密碼存於資料庫（需要 PostgreSQL）', () => {
  let pool: pg.Pool
  beforeAll(async () => {
    await migrate(cfg)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
  })
  afterAll(async () => {
    await pool?.end()
    await adminSql('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
  })

  it('尚未變更時以預設密碼驗證，且資料庫沒有紀錄', async () => {
    expect(await getSetting(pool, SETTING_KEYS.adminPasswordHash, GLOBAL_SCOPE)).toBeUndefined()
    expect(await verifyAdminPassword(pool, DEFAULT_ADMIN_PASSWORD)).toBe(true)
    expect(await verifyAdminPassword(pool, 'nope')).toBe(false)
  })

  it('變更後：只存雜湊、舊密碼失效、新密碼生效', async () => {
    await changeAdminPassword(pool, DEFAULT_ADMIN_PASSWORD, 'new-Pass-9')
    const row = await pool.query("SELECT value::text AS v FROM app_setting WHERE scope = 'global' AND key = $1", [SETTING_KEYS.adminPasswordHash])
    expect(row.rows).toHaveLength(1)
    expect(row.rows[0].v).toMatch(/^"scrypt\$/)
    expect(row.rows[0].v).not.toContain('new-Pass-9')
    expect(await verifyAdminPassword(pool, DEFAULT_ADMIN_PASSWORD)).toBe(false)
    expect(await verifyAdminPassword(pool, 'new-Pass-9')).toBe(true)
  })

  it('變更需要正確的目前密碼；新密碼不合規則時不會寫入', async () => {
    await expect(changeAdminPassword(pool, 'wrong', 'another-1')).rejects.toThrow(/目前密碼不正確/)
    await expect(changeAdminPassword(pool, 'new-Pass-9', 'ab')).rejects.toBeInstanceOf(ValidationError)
    expect(await verifyAdminPassword(pool, 'new-Pass-9')).toBe(true)
    await changeAdminPassword(pool, 'new-Pass-9', 'third-Pass')
    expect(await verifyAdminPassword(pool, 'third-Pass')).toBe(true)
  })
})
