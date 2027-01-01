import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import { connectionLossIn } from '../src/main/scan/outage'
import { runScan } from '../src/main/scan/scanner'
import { ScanScheduler } from '../src/main/scan/scheduler'

// 離線補收（FR-13）：資料庫連不上時 App 不崩潰；恢復後依掃描進度補收，無遺漏、無重複。
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_off_${suffix}`, user: `cm_off_app_${suffix}`, password: 'test-only-password' }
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

const j = (o: object) => JSON.stringify(o) + '\n'
const user = (n: number) => j({ type: 'user', sessionId: 's1', uuid: `u${n}`, timestamp: `2026-03-01T09:0${n}:00.000Z`, cwd: 'C:\\w', isSidechain: false, message: { role: 'user', content: `提問 ${n}` } })
const reply = (n: number) => j({ type: 'assistant', sessionId: 's1', uuid: `a${n}`, timestamp: `2026-03-01T09:0${n}:05.000Z`, cwd: 'C:\\w', isSidechain: false,
  message: { id: `m${n}`, role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: `回應 ${n}` }], usage: { input_tokens: 10, output_tokens: 5 } } })

describe('連線中斷偵測', () => {
  it('從掃描摘要找出連線中斷的錯誤；一般檔案錯誤不算', () => {
    const base = { mode: 'incremental', baseline: false, filesTotal: 2, filesWithNewData: 0, filesUnchanged: 0, filesBaselined: 0, filesFailed: 1, stats: {} as any, startedAt: '', durationMs: 0 } as const
    expect(connectionLossIn({ ...base, errors: [{ file: 'a', message: 'Connection terminated unexpectedly' }] })).toBe('Connection terminated unexpectedly')
    expect(connectionLossIn({ ...base, errors: [{ file: 'a', message: '單一行超過大小上限' }] })).toBeUndefined()
  })
})

describe.skipIf(!available)('離線補收（需要 PostgreSQL）', () => {
  let pool: pg.Pool
  let root: string
  let dir: string
  let file: string
  const count = async (t: string) => Number((await pool.query(`SELECT count(*) FROM ${t}`)).rows[0].count)

  beforeAll(async () => {
    await migrate(cfg)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
    root = mkdtempSync(join(tmpdir(), 'cm-off-'))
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
    file = join(dir, 'proj', 's1.jsonl')
    writeFileSync(file, user(1) + reply(1))
    await adminSql(cfg.database, 'TRUNCATE tool_call, usage, message_part, message, session, project, scan_state, app_setting RESTART IDENTITY CASCADE')
  })

  it('排程：資料庫連不上的週期略過掃描、不丟錯；恢復後一次補收中斷期間新增的內容，且不重複', async () => {
    await runScan(pool, dir, 'import') // 先有一輪資料
    expect(await count('message')).toBe(2)

    // 中斷期間 Agent 持續產生紀錄
    appendFileSync(file, user(2) + reply(2) + user(3) + reply(3))

    let up = false
    const results: string[] = []
    const sch = new ScanScheduler({
      getIntervalMinutes: () => 60,
      ensureDatabase: async () => up,
      runScan: () => runScan(pool, dir, 'incremental'),
      onResult: (r) => results.push(r.ok ? `ok:${r.summary.stats.messagesNew}` : `skip`)
    })
    await sch.runNow()
    expect(results).toEqual(['skip']) // 連不上：沒有拋錯，也沒有寫入
    expect(await count('message')).toBe(2)

    up = true
    await sch.runNow()
    expect(results).toEqual(['skip', 'ok:4']) // 恢復後補收 2 輪提問與回應
    expect(await count('message')).toBe(6)

    await sch.runNow() // 再掃一次：沒有新內容，不重複
    expect(await count('message')).toBe(6)
    expect(await count('usage')).toBe(3)
  })

  it('掃描途中資料庫中斷：進度不前進，下一輪補收，沒有遺漏', async () => {
    await runScan(pool, dir, 'import')
    appendFileSync(file, user(2) + reply(2))

    // 模擬連線中斷：連線池一律拒絕連線
    const dead = new pg.Pool({ host: cfg.host, port: 1, user: cfg.user, password: cfg.password, database: cfg.database, connectionTimeoutMillis: 500 })
    const failed = await runScan(dead, dir, 'incremental').catch((e) => e as Error)
    await dead.end().catch(() => {})
    // 連 scan_state 都讀不到時整輪丟錯；呼叫端（index.ts）會把它視為連線中斷
    expect(failed).toBeInstanceOf(Error)
    expect(await count('message')).toBe(2)

    const recovered = await runScan(pool, dir, 'incremental')
    expect(recovered.filesFailed).toBe(0)
    expect(await count('message')).toBe(4)
  })
})
