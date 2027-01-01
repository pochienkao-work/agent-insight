import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getEffectiveInterval, setScanInterval, validateInterval } from '../src/main/app-settings'
import { DEFAULT_CONFIG, loadConfig, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import { ingestBatch } from '../src/main/ingest/ingest'
import { parseLine } from '../src/main/parser/transcript'
import { EPOCH, listPriceSummaries, savePrice, validatePriceInput, ValidationError } from '../src/main/prices'
import { getTokenStats } from '../src/main/queries/stats'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_set_${suffix}`, user: `cm_set_app_${suffix}`, password: 'test-only-password' }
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

const price = { model: 'model-x', inputPerMtok: 1, outputPerMtok: 5, cacheWritePerMtok: 1.25, cacheReadPerMtok: 0.1 }

describe('輸入驗證', () => {
  it('單價：模型名稱必填，四項皆為 0 以上的有限數字', () => {
    expect(validatePriceInput({ ...price, model: '  model-y  ' }).model).toBe('model-y')
    expect(() => validatePriceInput({ ...price, model: '   ' })).toThrow(ValidationError)
    expect(() => validatePriceInput({ ...price, inputPerMtok: -1 })).toThrow(/輸入單價/)
    expect(() => validatePriceInput({ ...price, outputPerMtok: NaN })).toThrow(/輸出單價/)
    expect(() => validatePriceInput({ ...price, cacheWritePerMtok: Infinity })).toThrow(/快取寫入/)
    expect(() => validatePriceInput({ ...price, cacheReadPerMtok: '3' as any })).toThrow(/快取讀取/)
    expect(() => validatePriceInput({ ...price, model: 'x'.repeat(201) })).toThrow(/過長/)
    expect(() => validatePriceInput(null as any)).toThrow(ValidationError)
  })

  it('掃描間隔：1 到 1440 的整數', () => {
    expect(validateInterval(10)).toBe(10)
    expect(validateInterval(1)).toBe(1)
    expect(validateInterval(1440)).toBe(1440)
    for (const bad of [0, -5, 1441, 2.5, NaN, '10', null, undefined]) {
      expect(() => validateInterval(bad), String(bad)).toThrow(ValidationError)
    }
  })
})

describe('設定檔載入', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cm-cfg-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const write = (name: string, content: string) => {
    const p = join(dir, name)
    writeFileSync(p, content)
    return p
  }

  it('找不到設定檔時使用預設值並提示', () => {
    const r = loadConfig(join(dir, '不存在.json'))
    expect(r.source).toBe('default')
    expect(r.config.scan.intervalMinutes).toBe(10)
    expect(r.warnings[0]).toMatch(/找不到設定檔/)
  })

  it('讀取有效設定，缺漏的欄位沿用預設值', () => {
    const r = loadConfig(write('ok.json', JSON.stringify({ database: { port: 6000 }, scan: { intervalMinutes: 30, projectsDir: 'D:\\x' } })))
    expect(r.source).toBe('file')
    expect(r.warnings).toEqual([])
    expect(r.config.database.port).toBe(6000)
    expect(r.config.database.host).toBe('127.0.0.1')
    expect(r.config.scan).toMatchObject({ intervalMinutes: 30, projectsDir: 'D:\\x' })
    expect(r.config.scan.codexDir).toMatch(/\.codex/) // 未設定時使用預設的 ~/.codex/sessions
  })

  it('間隔不合法或型別錯誤時改用預設值並提示', () => {
    const r = loadConfig(write('bad.json', JSON.stringify({ database: { port: '5433' }, scan: { intervalMinutes: 0 } })))
    expect(r.config.scan.intervalMinutes).toBe(10)
    expect(r.config.database.port).toBe(5433)
    expect(r.warnings.length).toBe(2)
  })

  it('JSON 損毀時使用預設值並提示', () => {
    const r = loadConfig(write('broken.json', '{ 壞掉'))
    expect(r.source).toBe('default')
    expect(r.warnings[0]).toMatch(/無法解析/)
  })
})

describe.skipIf(!available)('單價版本與掃描間隔（需要 PostgreSQL）', () => {
  let pool: pg.Pool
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
    await adminSql(cfg.database, 'TRUNCATE tool_call, usage, message_part, message, session, project, model_price, app_setting RESTART IDENTITY CASCADE')
  })

  const msg = (id: string, ts: string, model: string, input: number) =>
    JSON.stringify({
      type: 'assistant', sessionId: 's1', uuid: `u-${id}`, timestamp: ts, cwd: 'C:\\d', isSidechain: false,
      message: { id, role: 'assistant', model, content: [{ type: 'text', text: 'x' }],
        usage: { input_tokens: input, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }
    })
  const load = (lines: string[]) => ingestBatch(pool, { folderKey: 'p', subagentFile: false }, lines.map(parseLine))
  const all = { from: new Date(0), to: new Date('2100-01-01T00:00:00Z') }

  it('第一筆單價從最早時間生效，涵蓋所有歷史資料', async () => {
    await load([msg('old', '2025-01-01T00:00:00Z', 'model-x', 1_000_000)])
    const p = await savePrice(pool, price, new Date('2026-03-10T00:00:00Z'))
    expect(p.effectiveFrom).toBe(EPOCH)
    expect((await getTokenStats(pool, all)).totals.costUsd).toBeCloseTo(1, 6)
  })

  it('改價新增版本，舊資料仍以舊價計算；舊版本不被覆蓋', async () => {
    await load([
      msg('before', '2026-03-05T00:00:00Z', 'model-x', 1_000_000),
      msg('after', '2026-03-12T00:00:00Z', 'model-x', 1_000_000)
    ])
    await savePrice(pool, price, new Date('2026-01-01T00:00:00Z')) // 輸入 1 美元
    const v2 = await savePrice(pool, { ...price, inputPerMtok: 3 }, new Date('2026-03-10T00:00:00Z'))
    expect(v2.effectiveFrom).toBe('2026-03-10T00:00:00.000Z')

    const t = await getTokenStats(pool, all)
    expect(t.totals.costUsd).toBeCloseTo(1 + 3, 6) // 3/5 用舊價，3/12 用新價

    const s = (await listPriceSummaries(pool)).find((x) => x.model === 'model-x')!
    expect(s.history.length).toBe(2)
    expect(s.current?.inputPerMtok).toBe(3)
    expect(s.history[1].inputPerMtok).toBe(1) // 舊版本仍在
  })

  it('單價與目前相同時不新增版本', async () => {
    await savePrice(pool, price, new Date('2026-01-01T00:00:00Z'))
    await savePrice(pool, { ...price }, new Date('2026-02-01T00:00:00Z'))
    expect((await listPriceSummaries(pool))[0].history.length).toBe(1)
  })

  it('有用量但尚未設定單價的模型會列出並標示', async () => {
    await load([msg('m1', '2026-03-05T00:00:00Z', 'model-unpriced', 10), msg('m2', '2026-03-05T00:00:01Z', '<synthetic>', 0)])
    const list = await listPriceSummaries(pool)
    expect(list.map((x) => x.model)).toEqual(['model-unpriced'])
    expect(list[0]).toMatchObject({ current: null, hasUsage: true })
    const t = await getTokenStats(pool, all)
    expect(t.totals.unpricedMessages).toBe(1)
  })

  it('掃描間隔：使用者設定優先於設定檔，且會持久保存', async () => {
    expect(await getEffectiveInterval(pool, 10)).toEqual({ minutes: 10, source: 'config' })
    expect(await setScanInterval(pool, 25)).toBe(25)
    expect(await getEffectiveInterval(pool, 10)).toEqual({ minutes: 25, source: 'user' })
    await expect(setScanInterval(pool, 0)).rejects.toThrow(ValidationError)
    expect((await getEffectiveInterval(pool, 10)).minutes).toBe(25) // 驗證失敗不影響原值
  })
})
