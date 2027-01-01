import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import type { Identity } from '../src/main/identity'
import { ingestBatch } from '../src/main/ingest/ingest'
import { TransferManager, transferHistory } from '../src/main/migration/transfer'
import { parseLine } from '../src/main/parser/transcript'

// 歷史遷移（FR-15）：本機資料庫 → 共用資料庫，先遮罩、冪等、只帶走自己的資料。全為自製假資料。
const suffix = randomBytes(4).toString('hex')
const mkCfg = (tag: string): DbConfig => ({ ...DEFAULT_CONFIG.database, database: `cm_tr_${tag}_${suffix}`, user: `cm_tr_${tag}_app_${suffix}`, password: 'test-only-password' })
const localCfg = mkCfg('l')
const sharedCfg = mkCfg('s')

async function probe(): Promise<boolean> {
  const c = new pg.Client({ host: localCfg.host, port: localCfg.port, user: localCfg.adminUser, password: localCfg.adminPassword, database: 'postgres', connectionTimeoutMillis: 2000 })
  try { await c.connect(); await c.end(); return true } catch { return false }
}
const available = await probe()
async function adminSql(db: string, sql: string) {
  const c = new pg.Client({ host: localCfg.host, port: localCfg.port, user: localCfg.adminUser, password: localCfg.adminPassword, database: db })
  await c.connect()
  try { await c.query(sql) } finally { await c.end() }
}

const ME: Identity = { osUser: 'alice', hostname: 'PC-A' }
const OTHER: Identity = { osUser: 'bob', hostname: 'PC-B' }
const SECRET = '我的信箱 a@b.co，信用卡 4111111111111111，password=abc12345'
const j = (o: object) => JSON.stringify(o)
const lines = (session: string, tag: string, withTool = true) => [
  j({ type: 'user', sessionId: session, uuid: `u-${tag}`, timestamp: '2026-03-01T09:00:00.000Z', cwd: 'C:\\work\\a', isSidechain: false, message: { role: 'user', content: SECRET } }),
  j({ type: 'assistant', sessionId: session, uuid: `a1-${tag}`, timestamp: '2026-03-01T09:00:05.000Z', cwd: 'C:\\work\\a', isSidechain: false,
    message: { id: `m-${tag}`, role: 'assistant', model: 'claude-test', usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 },
      content: [{ type: 'text', text: '第一段，' }, ...(withTool ? [{ type: 'tool_use', id: `tu-${tag}`, name: 'Write', input: { file_path: `C:\\work\\${tag}.txt` } }] : [])] } }),
  j({ type: 'assistant', sessionId: session, uuid: `a2-${tag}`, timestamp: '2026-03-01T09:00:06.000Z', cwd: 'C:\\work\\a', isSidechain: false,
    message: { id: `m-${tag}`, role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: '第二段。' + SECRET }] } }),
  j({ type: 'ai-title', sessionId: session, aiTitle: '寄信給 a@b.co' })
].map(parseLine)

describe.skipIf(!available)('歷史遷移（需要 PostgreSQL）', () => {
  let local: pg.Pool
  let shared: pg.Pool
  const q = async (p: pg.Pool, sql: string) => (await p.query(sql)).rows

  beforeAll(async () => {
    await migrate(localCfg)
    await migrate(sharedCfg)
    local = new pg.Pool({ host: localCfg.host, port: localCfg.port, user: localCfg.user, password: localCfg.password, database: localCfg.database })
    shared = new pg.Pool({ host: sharedCfg.host, port: sharedCfg.port, user: sharedCfg.user, password: sharedCfg.password, database: sharedCfg.database })
    // 本機庫（不遮罩）：兩個 session 屬於我，一個屬於別人
    await ingestBatch(local, { folderKey: 'proj-a', subagentFile: false, source: 'claude-code', identity: ME }, [...lines('s1', 't1'), ...lines('s2', 't2', false)])
    await ingestBatch(local, { folderKey: 'proj-a', subagentFile: false, source: 'claude-code', identity: OTHER }, lines('s-other', 'bob'))
  })
  afterAll(async () => {
    await local?.end()
    await shared?.end()
    for (const c of [localCfg, sharedCfg]) {
      await adminSql('postgres', `DROP DATABASE IF EXISTS "${c.database}" WITH (FORCE)`)
      await adminSql('postgres', `DROP ROLE IF EXISTS "${c.user}"`)
    }
  })

  it('前提：本機庫保留原文（未遮罩）', async () => {
    const c = await q(local, `SELECT content FROM message_part WHERE content LIKE '%4111%'`)
    expect(c.length).toBeGreaterThan(0)
  })

  it('遷移：只帶走自己的資料；全文與標題先遮罩；用量、工具、順序都完整', async () => {
    const progress: number[] = []
    const r = await transferHistory({ source: local, target: shared, identity: ME, batchSessions: 1, onProgress: (p) => progress.push(p.sessionsDone) })
    expect(r.sessions).toBe(2)
    expect(progress).toEqual([0, 1, 2]) // 每批回報進度（每批 1 個 session）

    expect((await q(shared, `SELECT session_id, os_user, hostname, source FROM session ORDER BY session_id`))).toEqual([
      { session_id: 's1', os_user: 'alice', hostname: 'PC-A', source: 'claude-code' },
      { session_id: 's2', os_user: 'alice', hostname: 'PC-A', source: 'claude-code' }
    ]) // 沒有 s-other
    expect(await q(shared, `SELECT count(*)::int AS n FROM project`)).toEqual([{ n: 1 }])

    const parts = (await q(shared, `SELECT content FROM message_part`)).map((x) => x.content as string)
    expect(parts.length).toBeGreaterThan(0)
    for (const t of parts) expect(t).not.toMatch(/a@b\.co|4111111111111111|abc12345/)
    expect(parts.some((t) => t.includes('[已遮罩:Email]') && t.includes('[已遮罩:信用卡]'))).toBe(true)
    expect(await q(shared, `SELECT title FROM session ORDER BY session_id LIMIT 1`)).toEqual([{ title: '寄信給 [已遮罩:Email]' }])

    // 同一則 assistant 訊息的兩段文字維持原本順序
    const seq = await q(shared, `SELECT p.content FROM message_part p JOIN message m ON m.id = p.message_id WHERE m.external_id = 'm-t1' ORDER BY p.seq`)
    expect(seq[0].content).toBe('第一段，')
    expect(seq[1].content.startsWith('第二段。')).toBe(true)

    expect(await q(shared, `SELECT input_tokens::int AS i, output_tokens::int AS o, cache_creation_tokens::int AS cc, cache_read_tokens::int AS cr FROM usage`)).toEqual([{ i: 10, o: 20, cc: 3, cr: 4 }, { i: 10, o: 20, cc: 3, cr: 4 }]) // 兩個 session 各一筆
    expect(await q(shared, `SELECT name, file_path FROM tool_call`)).toEqual([{ name: 'Write', file_path: 'C:\\work\\t1.txt' }])
  })

  it('來源庫不被修改（仍是原文）', async () => {
    expect((await q(local, `SELECT count(*)::int AS n FROM message_part WHERE content LIKE '%4111111111111111%'`))[0].n).toBeGreaterThan(0)
  })

  it('重複執行不會產生重複資料（冪等）', async () => {
    const before = await q(shared, `SELECT (SELECT count(*) FROM message)::int AS m, (SELECT count(*) FROM message_part)::int AS p, (SELECT count(*) FROM usage)::int AS u, (SELECT count(*) FROM tool_call)::int AS t, (SELECT count(*) FROM session)::int AS s`)
    await transferHistory({ source: local, target: shared, identity: ME })
    const after = await q(shared, `SELECT (SELECT count(*) FROM message)::int AS m, (SELECT count(*) FROM message_part)::int AS p, (SELECT count(*) FROM usage)::int AS u, (SELECT count(*) FROM tool_call)::int AS t, (SELECT count(*) FROM session)::int AS s`)
    expect(after).toEqual(before)
  })

  it('TransferManager：目前連線是本機、或沒有原本的本機連線紀錄時拒絕；成功時狀態為 done', async () => {
    const m = new TransferManager()
    await expect(m.run({ previousLocal: undefined, targetHost: 'db.company.internal', target: shared })).rejects.toThrow(/找不到原本的本機/)
    await expect(
      m.run({ previousLocal: { host: '127.0.0.1', port: localCfg.port, database: localCfg.database, user: localCfg.user, password: localCfg.password }, targetHost: '127.0.0.1', target: shared })
    ).rejects.toThrow(/不需要遷移/)

    const states: string[] = []
    const st = await m.run({
      previousLocal: { host: localCfg.host, port: localCfg.port, database: localCfg.database, user: localCfg.user, password: localCfg.password },
      targetHost: 'db.company.internal', // 視為共用庫（實際連到的 shared 池仍是測試資料庫）
      target: shared,
      onChange: (s) => states.push(s.state)
    })
    // 遷移的身分是「目前登入者」，而測試資料屬於 alice／PC-A，所以不會有資料被帶走，但流程應成功結束
    expect(st.state).toBe('done')
    expect(st.error).toBeNull()
    expect(states[0]).toBe('running')
    expect(states[states.length - 1]).toBe('done')
    expect(m.isRunning).toBe(false)
  })

  it('來源連不上時狀態為 failed 並帶錯誤說明（不含密碼）', async () => {
    const m = new TransferManager()
    const st = await m.run({
      previousLocal: { host: '127.0.0.1', port: 1, database: 'x', user: 'u', password: 'secret-pw-123' },
      targetHost: 'db.company.internal',
      target: shared
    })
    expect(st.state).toBe('failed')
    expect(st.error).toBeTruthy()
    expect(JSON.stringify(st)).not.toContain('secret-pw-123')
  })
})
