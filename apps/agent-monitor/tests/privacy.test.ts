import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import { isLocalHost, shouldMaskForHost } from '../src/main/privacy/host'
import { luhnValid, maskText, twIdValid } from '../src/main/privacy/mask'
import { maskerFor, runScan } from '../src/main/scan/scanner'

// 全為自製的假資料：信用卡使用公開的測試卡號，身分證使用公開的範例字號，其餘皆為虛構。

describe('本機／共用庫判定', () => {
  it('localhost、127.0.0.1、::1 視為本機，其餘為共用庫', () => {
    for (const h of ['localhost', 'LOCALHOST', ' 127.0.0.1 ', '::1', '[::1]', undefined, null, '']) expect(isLocalHost(h as any)).toBe(true)
    for (const h of ['db.company.internal', '10.0.0.5', '192.168.1.20', '127.0.0.2', 'example.com']) expect(isLocalHost(h)).toBe(false)
    expect(shouldMaskForHost('db.company.internal')).toBe(true)
    expect(shouldMaskForHost('127.0.0.1')).toBe(false)
  })
})

describe('依連線主機決定是否遮罩（掃描寫入的接線）', () => {
  it('本機主機不遮罩；共用庫主機（IP、網域、區網位址）遮罩；可明確覆寫', () => {
    for (const h of ['127.0.0.1', 'localhost', '::1', undefined]) expect(maskerFor(h)).toBeUndefined()
    for (const h of ['db.company.internal', '10.1.2.3', '192.168.0.9', 'example.com']) expect(maskerFor(h)).toBe(maskText)
    expect(maskerFor('127.0.0.1', true)).toBe(maskText)
    expect(maskerFor('db.company.internal', false)).toBeUndefined()
  })

  it('實際建立的連線池：host 設為共用庫主機時，掃描會採用遮罩', () => {
    const shared = new pg.Pool({ host: 'db.company.internal', port: 5432 })
    const local = new pg.Pool({ host: '127.0.0.1', port: 5433 })
    expect(maskerFor(shared.options.host)).toBe(maskText)
    expect(maskerFor(local.options.host)).toBeUndefined()
    void shared.end()
    void local.end()
  })
})

describe('檢查碼', () => {
  it('Luhn：公開測試卡號通過，亂數不通過', () => {
    expect(luhnValid('4111111111111111')).toBe(true)
    expect(luhnValid('5555555555554444')).toBe(true)
    expect(luhnValid('4111111111111112')).toBe(false)
  })
  it('台灣身分證檢查碼', () => {
    expect(twIdValid('A123456789')).toBe(true)
    expect(twIdValid('A123456788')).toBe(false)
    expect(twIdValid('a123456789')).toBe(false)
  })
})

describe('maskText 遮罩規則', () => {
  it('API Key／Token', () => {
    expect(maskText('key=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123')).not.toMatch(/sk-ant/)
    expect(maskText('用 ghp_abcdefghijklmnopqrstuvwxyz0123456789 登入')).toBe('用 [已遮罩:金鑰] 登入')
    expect(maskText('AKIAABCDEFGHIJKLMNOP')).toBe('[已遮罩:金鑰]')
    expect(maskText('Authorization: Bearer abcdefghijklmnop1234567890')).toBe('Authorization: Bearer [已遮罩:金鑰]')
    expect(maskText('eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4')).toBe('[已遮罩:金鑰]')
  })

  it('密碼類欄位：保留欄位名稱，只遮罩值', () => {
    expect(maskText('password=hunter2secret')).toBe('password=[已遮罩:密碼]')
    expect(maskText('DB_PASSWORD: "p@ss w0rd"')).toBe('DB_PASSWORD: [已遮罩:密碼]')
    expect(maskText('{"api_key": "abcd1234efgh"}')).toBe('{"api_key": [已遮罩:金鑰]}')
    expect(maskText('密碼：abc12345')).toBe('密碼：[已遮罩:密碼]')
    expect(maskText('password=hunter')).toBe('password=[已遮罩:密碼]') // 單純英文字也視為密碼
    expect(maskText('postgres://admin:S3cretPw@db.local:5432/x')).toBe('postgres://admin:[已遮罩:密碼]@db.local:5432/x')
  })

  it('不誤傷：佔位符、範例值、max_tokens 之類的欄位', () => {
    for (const t of ['password=<你的密碼>', 'password=${PASSWORD}', 'password=null', 'password=***', 'max_tokens: 4096', 'token_count = 12', 'const token = process.env.TOKEN',
      'api_key = self.api_key', 'token = getToken()', 'secret=MY_SECRET_NAME', 'apiKey: someApiKey', 'password = user_input'])
      expect(maskText(t)).toBe(t)
  })

  it('信用卡：通過 Luhn 才遮罩（含空格、連字號）', () => {
    expect(maskText('卡號 4111 1111 1111 1111 到期')).toBe('卡號 [已遮罩:信用卡] 到期')
    expect(maskText('5555-5555-5555-4444')).toBe('[已遮罩:信用卡]')
    expect(maskText('訂單編號 1234567890123456')).toBe('訂單編號 1234567890123456') // 沒通過 Luhn
  })

  it('身分證字號：通過檢查碼才遮罩', () => {
    expect(maskText('身分證 A123456789')).toBe('身分證 [已遮罩:身分證]')
    expect(maskText('代碼 A123456788')).toBe('代碼 A123456788')
  })

  it('電話與 email', () => {
    expect(maskText('手機 0912-345-678、0912345678')).toBe('手機 [已遮罩:電話]、[已遮罩:電話]')
    expect(maskText('市話 (02)2345-6789 或 02-2345-6789')).toBe('市話 [已遮罩:電話] 或 [已遮罩:電話]')
    expect(maskText('+886 912 345 678')).toBe('[已遮罩:電話]')
    expect(maskText('寄給 alice.wang+test@example.com.tw 即可')).toBe('寄給 [已遮罩:Email] 即可')
  })

  it('不誤傷日期、時間戳與一般數字', () => {
    for (const t of ['2026-03-01 10:20:30', '1772359260000', '共 12345 筆', 'v1.2.3', 'port 5433'])
      expect(maskText(t)).toBe(t)
  })

  it('台灣地址（盡力而為）', () => {
    expect(maskText('寄到台北市信義區松仁路100號5樓')).toBe('寄到[已遮罩:地址]')
    expect(maskText('新北市板橋區文化路一段188巷3弄12號')).toBe('[已遮罩:地址]')
    expect(maskText('在松仁路附近')).toBe('在松仁路附近') // 沒有門牌號
  })

  it('同一段文字含多種敏感資料；重複遮罩結果不變（冪等）', () => {
    const t = 'email: a@b.co, 手機 0912345678, 卡 4111111111111111, password=abc12345'
    const once = maskText(t)
    expect(once).not.toMatch(/a@b\.co|0912345678|4111|abc12345/)
    expect(maskText(once)).toBe(once)
  })

  it('空字串與沒有敏感資料的文字原樣回傳', () => {
    expect(maskText('')).toBe('')
    expect(maskText('今天要統計本週的用量')).toBe('今天要統計本週的用量')
  })
})

// ---------- 寫入流程整合 ----------
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_prv_${suffix}`, user: `cm_prv_app_${suffix}`, password: 'test-only-password' }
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

describe.skipIf(!available)('寫入前遮罩（需要 PostgreSQL）', () => {
  let pool: pg.Pool
  let root: string
  let dir: string
  const secret = '我的信箱 a@b.co，信用卡 4111111111111111，password=abc12345'
  const transcript = () =>
    JSON.stringify({ type: 'user', sessionId: 's1', uuid: 'u1', timestamp: '2026-03-01T10:00:00.000Z', cwd: 'C:\\w', isSidechain: false, message: { role: 'user', content: secret } }) + '\n' +
    JSON.stringify({ type: 'assistant', sessionId: 's1', uuid: 'a1', timestamp: '2026-03-01T10:00:01.000Z', cwd: 'C:\\w', isSidechain: false,
      message: { id: 'm1', role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: '收到：' + secret }], usage: { input_tokens: 1, output_tokens: 1 } } }) + '\n' +
    JSON.stringify({ type: 'ai-title', sessionId: 's1', aiTitle: '寄信給 a@b.co' }) + '\n'
  const contents = async () => (await pool.query(`SELECT content FROM message_part ORDER BY content`)).rows.map((r) => r.content as string)

  beforeAll(async () => {
    await migrate(cfg)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
    root = mkdtempSync(join(tmpdir(), 'cm-prv-'))
  })
  afterAll(async () => {
    await pool?.end()
    await adminSql('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await adminSql('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
    rmSync(root, { recursive: true, force: true })
  })
  beforeEach(async () => {
    dir = mkdtempSync(join(root, 'p-'))
    mkdirSync(join(dir, 'proj'), { recursive: true })
    writeFileSync(join(dir, 'proj', 's1.jsonl'), transcript())
    await adminSql(cfg.database, 'TRUNCATE tool_call, usage, message_part, message, session, project, scan_state, app_setting RESTART IDENTITY CASCADE')
  })

  it('本機資料庫（連線主機 127.0.0.1）：預設不遮罩，保留原文', async () => {
    expect(pool.options.host).toBe('127.0.0.1')
    await runScan(pool, dir, 'import')
    const c = await contents()
    expect(c.every((t) => t.includes('4111111111111111') && t.includes('abc12345'))).toBe(true)
    expect((await pool.query(`SELECT title FROM session`)).rows[0].title).toBe('寄信給 a@b.co')
  })

  it('共用資料庫模式（mask=true）：提問、回應與標題都在寫入前遮罩，資料庫中找不到原文', async () => {
    await runScan(pool, dir, 'import', { mask: true })
    const c = await contents()
    expect(c).toHaveLength(2)
    for (const t of c) {
      expect(t).toContain('[已遮罩:Email]')
      expect(t).toContain('[已遮罩:信用卡]')
      expect(t).toContain('password=[已遮罩:密碼]')
      expect(t).not.toMatch(/a@b\.co|4111111111111111|abc12345/)
    }
    expect((await pool.query(`SELECT title FROM session`)).rows[0].title).toBe('寄信給 [已遮罩:Email]')
    const leaked = await pool.query(`SELECT 1 FROM message_part WHERE content LIKE '%4111%' OR content LIKE '%abc12345%'`)
    expect(leaked.rowCount).toBe(0)
  })

  it('遮罩後重複匯入仍冪等', async () => {
    await runScan(pool, dir, 'import', { mask: true })
    await runScan(pool, dir, 'import', { mask: true })
    expect((await contents()).length).toBe(2)
  })
})
