import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { listMigrations, migrate } from '../src/main/db/migrate'

// 整合測試：舊版資料（Antigravity 寫在 gemini 底下）升級後的改歸屬與對帳。需要 pnpm db:up，連不上時略過。
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_ag_${suffix}`, user: `cm_ag_app_${suffix}`, password: 'test-only-password' }
const connect = (database: string, user = cfg.adminUser, password = cfg.adminPassword) =>
  new pg.Client({ host: cfg.host, port: cfg.port, user, password, database, connectionTimeoutMillis: 2000 })

async function probe(): Promise<boolean> {
  const c = connect('postgres')
  try {
    await c.connect()
    await c.end()
    return true
  } catch {
    return false
  }
}
const available = await probe()
const identity = { osUser: 'tester', hostname: 'PC-A' }
const logPath = (id: string) => `C:\\u\\.gemini\\antigravity-ide\\brain\\${id}\\.system_generated\\logs\\transcript_full.jsonl`

describe.skipIf(!available)('Antigravity 改歸屬 migration（需要 PostgreSQL）', () => {
  let db: pg.Client
  const rows = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows
  const totals = async () =>
    (await rows(`SELECT (SELECT count(*) FROM session)::int AS sessions, (SELECT count(*) FROM message)::int AS messages,
                        (SELECT count(*) FROM tool_call)::int AS tools, (SELECT count(*) FROM message_part)::int AS parts`))[0]

  async function oldSession(id: string, folder: string, externalIds: string[]) {
    const p = await rows(
      `INSERT INTO project (folder_key, source, os_user, hostname) VALUES ($1, 'gemini', 'tester', 'PC-A')
       ON CONFLICT (hostname, os_user, source, folder_key) DO UPDATE SET folder_key = excluded.folder_key RETURNING id`, [folder])
    await db.query(`INSERT INTO session (session_id, project_id, source, os_user, hostname) VALUES ($1, $2, 'gemini', 'tester', 'PC-A')
                    ON CONFLICT (session_id) DO NOTHING`, [id, p[0].id])
    for (const ext of externalIds) {
      const m = await rows(`INSERT INTO message (session_id, external_id, role, ts, source) VALUES ($1, $2, 'assistant', now(), 'gemini') RETURNING id`, [id, ext])
      await db.query(`INSERT INTO tool_call (tool_use_id, message_id, name) VALUES ($1, $2, 'run_command')`, [`${id}:${ext}`, m[0].id])
    }
  }
  const scanState = (path: string) =>
    db.query(`INSERT INTO scan_state (hostname, os_user, source, file_path, size_bytes, byte_offset, mtime_ms) VALUES ('PC-A', 'tester', 'gemini', $1, 10, 10, 5)`, [path])

  let before: Record<string, number>

  beforeAll(async () => {
    await migrate(cfg, listMigrations().filter((m) => m.version < '008'), identity)
    db = connect(cfg.database)
    await db.connect()
    await oldSession('ag-1', 'proj', ['step-0', 'step-1'])
    await oldSession('cli-1', 'proj', ['0b6a7c1e-uuid']) // Gemini CLI：同名專案，不可被改動
    await oldSession('ag-2', 'antigravity', ['step-3'])
    await scanState(logPath('ag-1'))
    await scanState('C:\\u\\.gemini\\tmp\\proj\\chats\\session-1.jsonl')
    await db.query(`INSERT INTO app_setting (scope, key, value) VALUES ('PC-A/tester', 'scan.baselineDoneAt.gemini', '"2026-11-01T00:00:00Z"')`)
    before = await totals()
    await migrate(cfg, listMigrations(), identity)
  })

  afterAll(async () => {
    await db?.end()
    const admin = connect('postgres')
    await admin.connect()
    await admin.query(`DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await admin.query(`DROP ROLE IF EXISTS "${cfg.user}"`)
    await admin.end()
  })

  it('只有 step-N 的 gemini session 改為 antigravity，總筆數不變', async () => {
    expect(await totals()).toEqual(before)
    expect(await rows(`SELECT s.session_id, s.source, p.source AS project_source, p.folder_key FROM session s JOIN project p ON p.id = s.project_id ORDER BY 1`)).toEqual([
      { session_id: 'ag-1', source: 'antigravity', project_source: 'antigravity', folder_key: 'proj' },
      { session_id: 'ag-2', source: 'antigravity', project_source: 'antigravity', folder_key: 'antigravity' },
      { session_id: 'cli-1', source: 'gemini', project_source: 'gemini', folder_key: 'proj' }
    ])
    expect(await rows(`SELECT source, count(*)::int AS n FROM message GROUP BY 1 ORDER BY 1`)).toEqual([{ source: 'antigravity', n: 3 }, { source: 'gemini', n: 1 }])
    // 搬空的 gemini 專案移除，仍有 CLI 資料的保留
    expect(await rows(`SELECT folder_key FROM project WHERE source = 'gemini'`)).toEqual([{ folder_key: 'proj' }])
    expect(await rows(`SELECT source, mtime_ms IS NULL AS reread, byte_offset::int FROM scan_state ORDER BY 1`)).toEqual([
      { source: 'antigravity', reread: true, byte_offset: 10 },
      { source: 'gemini', reread: false, byte_offset: 10 }
    ])
    expect(await rows(`SELECT value FROM app_setting WHERE key = 'scan.baselineDoneAt.antigravity'`)).toHaveLength(1)
  })

  it('舊版用戶端事後寫入的資料可重複改歸屬；重跑沒有變化', async () => {
    // 舊版：在已改歸屬的 session 追加訊息（來源 gemini、另建空的 gemini 專案），並新增一個 gemini session
    await oldSession('ag-2', 'antigravity', ['step-4'])
    await oldSession('ag-3', 'proj', ['step-0'])
    const mid = await totals()
    expect((await rows(`SELECT reclassify_antigravity('PC-A', 'tester') AS n`))[0].n).toBe(1)
    expect((await rows(`SELECT reclassify_antigravity('PC-A', 'tester') AS n`))[0].n).toBe(0)
    expect(await totals()).toEqual(mid)
    expect(await rows(`SELECT session_id FROM session WHERE source = 'gemini'`)).toEqual([{ session_id: 'cli-1' }])
    expect(await rows(`SELECT count(*)::int AS n FROM message WHERE source = 'gemini'`)).toEqual([{ n: 1 }])
    expect(await rows(`SELECT folder_key FROM project WHERE source = 'gemini'`)).toEqual([{ folder_key: 'proj' }])
  })

  it('到期清除只清參數欄位；AgentMonitor 帳號不能改保存期限與模型對應', async () => {
    await db.query(`UPDATE tool_call SET input_text = 'echo hi', action_kind = 'test' WHERE tool_use_id IN ('ag-1:step-0', 'ag-1:step-1')`)
    await db.query(`UPDATE message SET ts = now() - interval '181 days' WHERE session_id = 'ag-1' AND external_id = 'step-0'`)
    const app = connect(cfg.database, cfg.user, cfg.password)
    await app.connect()
    try {
      expect((await app.query('SELECT purge_tool_call_detail() AS n')).rows[0].n).toBe(1)
      await expect(app.query('UPDATE retention_setting SET detail_days = 1')).rejects.toThrow(/permission denied/)
      await expect(app.query(`INSERT INTO model_alias (model, priced_as, effective_from) VALUES ('a', 'b', now())`)).rejects.toThrow(/permission denied/)
    } finally {
      await app.end()
    }
    expect(await rows(`SELECT tool_use_id, input_text, action_kind, name FROM tool_call WHERE tool_use_id LIKE 'ag-1:%' ORDER BY 1`)).toEqual([
      { tool_use_id: 'ag-1:step-0', input_text: null, action_kind: 'test', name: 'run_command' },
      { tool_use_id: 'ag-1:step-1', input_text: 'echo hi', action_kind: 'test', name: 'run_command' }
    ])
  })
})
