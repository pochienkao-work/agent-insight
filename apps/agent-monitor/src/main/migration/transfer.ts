import pg from 'pg'
import type { TransferStatus } from '../../shared/settings'
import type { PreviousLocalDb } from '../config'
import { getIdentity, personalScope, type Identity } from '../identity'
import { detailCutoffMs } from '../ingest/detail'
import { isLocalHost } from '../privacy/host'
import { maskText, type Masker } from '../privacy/mask'
import { maskStoredInput } from '../privacy/tool-input'
import { SETTING_KEYS } from '../settings'

// 歷史遷移（FR-15）：把「本機資料庫」中屬於目前使用者與這台電腦的歷史資料，遮罩後寫入「共用資料庫」。
// - 以自然鍵寫入（ON CONFLICT DO NOTHING／取小取大），可重複執行，不會產生重複資料。
// - 提問與回應全文、session 標題一律先遮罩再寫入共用庫；來源庫不會被修改。
// - 只遷移目前身分的資料，不會帶走其他人的資料。

type Db = pg.Pool | pg.PoolClient

export interface TransferOptions {
  source: pg.Pool
  target: pg.Pool
  identity?: Identity
  mask?: Masker
  /** 一次處理幾個 session */
  batchSessions?: number
  onProgress?: (s: { sessionsTotal: number; sessionsDone: number; messagesCopied: number }) => void
}

export interface TransferResult {
  sessions: number
  messagesCopied: number
}

const n = (v: unknown): number => Number(v ?? 0)

export async function transferHistory(opts: TransferOptions): Promise<TransferResult> {
  const id = opts.identity ?? getIdentity()
  const mask = opts.mask ?? maskText
  const batch = opts.batchSessions ?? 50

  const total = n((await opts.source.query('SELECT count(*) AS c FROM session WHERE hostname = $1 AND os_user = $2', [id.hostname, id.osUser])).rows[0].c)
  let done = 0
  let copied = 0
  let after = ''
  opts.onProgress?.({ sessionsTotal: total, sessionsDone: 0, messagesCopied: 0 })

  const columns = await sourceColumns(opts.source)
  // 沿用來源的啟用時間點，目標已有紀錄則不覆蓋
  await opts.target.query(
    `INSERT INTO app_setting (scope, key, value) SELECT $1, $2, to_jsonb(v) FROM unnest($3::text[]) AS v ON CONFLICT (scope, key) DO NOTHING`,
    [personalScope(id), SETTING_KEYS.detailEnabledAt, await sourceEnabledAt(opts.source, id)]
  )

  for (;;) {
    const sessions = (
      await opts.source.query(
        `SELECT s.session_id, s.title, s.title_origin, s.first_ts, s.last_ts, s.source,
                ${columns.session},
                p.folder_key, p.display_path, p.source AS project_source
         FROM session s JOIN project p ON p.id = s.project_id
         WHERE s.hostname = $1 AND s.os_user = $2 AND s.session_id > $3
         ORDER BY s.session_id LIMIT $4`,
        [id.hostname, id.osUser, after, batch]
      )
    ).rows
    if (sessions.length === 0) break
    after = sessions[sessions.length - 1].session_id

    const client = await opts.target.connect()
    try {
      await client.query('BEGIN')
      copied += await copyBatch(opts.source, client, id, mask, sessions, columns)
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      client.release()
    }
    done += sessions.length
    opts.onProgress?.({ sessionsTotal: total, sessionsDone: done, messagesCopied: copied })
  }
  return { sessions: done, messagesCopied: copied }
}

/** 來源本機庫可能尚未升級到最新 schema：缺少的欄位以 NULL／預設值代替 */
async function sourceColumns(source: Db): Promise<{ session: string; tool: string }> {
  const r = await source.query(
    `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name IN ('session', 'tool_call')`
  )
  const have = new Set(r.rows.map((x) => x.c as string))
  const pick = (table: string, alias: string, name: string, fallback: string) =>
    have.has(`${table}.${name}`) ? `${alias}${name}` : `${fallback} AS ${name}`
  return {
    session: [
      pick('session', 's.', 'parent_session_id', 'NULL::text'),
      pick('session', 's.', 'is_subagent', 'false'),
      pick('session', 's.', 'agent_name', 'NULL::text')
    ].join(', '),
    tool: [pick('tool_call', '', 'action_kind', 'NULL::text'), pick('tool_call', '', 'input_text', 'NULL::text')].join(', ')
  }
}

async function sourceEnabledAt(source: Db, id: Identity): Promise<string[]> {
  const r = await source.query(`SELECT value #>> '{}' AS v FROM app_setting WHERE scope = $1 AND key = $2`, [personalScope(id), SETTING_KEYS.detailEnabledAt])
  return r.rows.map((x) => x.v as string)
}

async function copyBatch(
  source: Db,
  target: Db,
  id: Identity,
  mask: Masker,
  sessions: any[],
  columns: { session: string; tool: string }
): Promise<number> {
  // 1. 專案
  const projectIds = new Map<string, string>()
  for (const s of sessions) {
    const key = `${s.project_source}\u0000${s.folder_key}`
    if (projectIds.has(key)) continue
    const r = await target.query(
      `INSERT INTO project (folder_key, display_path, source, os_user, hostname) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (hostname, os_user, source, folder_key)
       DO UPDATE SET display_path = COALESCE(project.display_path, excluded.display_path)
       RETURNING id`,
      [s.folder_key, s.display_path, s.project_source, id.osUser, id.hostname]
    )
    projectIds.set(key, r.rows[0].id)
  }

  // 2. session（標題先遮罩）
  await target.query(
    `INSERT INTO session (session_id, project_id, title, title_origin, first_ts, last_ts, source, os_user, hostname,
       parent_session_id, is_subagent, agent_name)
     SELECT * FROM unnest($1::text[], $2::bigint[], $3::text[], $4::text[], $5::timestamptz[], $6::timestamptz[], $7::text[], $8::text[], $9::text[],
       $10::text[], $11::boolean[], $12::text[])
     ON CONFLICT (session_id) DO UPDATE SET
       first_ts = LEAST(session.first_ts, excluded.first_ts),
       last_ts = GREATEST(session.last_ts, excluded.last_ts),
       parent_session_id = COALESCE(session.parent_session_id, excluded.parent_session_id),
       is_subagent = session.is_subagent OR excluded.is_subagent,
       agent_name = COALESCE(session.agent_name, excluded.agent_name)`,
    [
      sessions.map((s) => s.session_id),
      sessions.map((s) => projectIds.get(`${s.project_source}\u0000${s.folder_key}`)),
      sessions.map((s) => (s.title ? mask(s.title) : null)),
      sessions.map((s) => s.title_origin),
      sessions.map((s) => s.first_ts),
      sessions.map((s) => s.last_ts),
      sessions.map((s) => s.source),
      sessions.map(() => id.osUser),
      sessions.map(() => id.hostname),
      sessions.map((s) => s.parent_session_id),
      sessions.map((s) => s.is_subagent),
      sessions.map((s) => (s.agent_name ? mask(s.agent_name) : null))
    ]
  )

  // 3. 訊息
  const sessionIds = sessions.map((s) => s.session_id)
  const msgs = (
    await source.query(
      `SELECT id, session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source
       FROM message WHERE session_id = ANY($1::text[]) ORDER BY id`,
      [sessionIds]
    )
  ).rows
  if (msgs.length === 0) return 0
  const inserted = await target.query(
    `INSERT INTO message (session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::text[], $6::text[], $7::text[], $8::text[], $9::boolean[], $10::text[])
     ON CONFLICT (session_id, external_id) DO NOTHING`,
    [
      msgs.map((m) => m.session_id), msgs.map((m) => m.external_id), msgs.map((m) => m.role), msgs.map((m) => m.ts),
      msgs.map((m) => m.model), msgs.map((m) => m.skill), msgs.map((m) => m.request_id), msgs.map((m) => m.command),
      msgs.map((m) => m.sidechain), msgs.map((m) => m.source)
    ]
  )
  const targetIds = new Map<string, string>()
  for (const r of (await target.query(`SELECT id, session_id, external_id FROM message WHERE session_id = ANY($1::text[])`, [sessionIds])).rows) {
    targetIds.set(`${r.session_id}\u0000${r.external_id}`, r.id)
  }
  const idMap = new Map<string, string>() // 來源訊息 id → 共用庫訊息 id
  for (const m of msgs) {
    const t = targetIds.get(`${m.session_id}\u0000${m.external_id}`)
    if (t) idMap.set(String(m.id), t)
  }
  const srcIds = msgs.map((m) => m.id)

  // 4. 用量
  const usage = (await source.query(`SELECT * FROM usage WHERE message_id = ANY($1::bigint[])`, [srcIds])).rows
  if (usage.length > 0) {
    await target.query(
      `INSERT INTO usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens)
       SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::bigint[], $4::bigint[], $5::bigint[])
       ON CONFLICT (message_id) DO NOTHING`,
      [
        usage.map((u) => idMap.get(String(u.message_id))),
        usage.map((u) => u.input_tokens), usage.map((u) => u.output_tokens),
        usage.map((u) => u.cache_creation_tokens), usage.map((u) => u.cache_read_tokens)
      ]
    )
  }

  // 5. 工具呼叫（file_path 不遮罩，與即時寫入的規則一致；指令與參數一律再遮罩一次，超過目標保存期限的不帶過去）
  const tools = (await source.query(`SELECT tool_use_id, message_id, name, file_path, skill_name, ${columns.tool} FROM tool_call WHERE message_id = ANY($1::bigint[])`, [srcIds])).rows
  if (tools.length > 0) {
    const cutoff = await detailCutoffMs(target, id)
    const tsOf = new Map<string, number>(msgs.map((m) => [String(m.id), new Date(m.ts).getTime()]))
    const detail = (t: any): string | null =>
      t.input_text && tsOf.get(String(t.message_id))! >= cutoff ? maskStoredInput(t.input_text) : null
    await target.query(
      `INSERT INTO tool_call (tool_use_id, message_id, name, file_path, skill_name, action_kind, input_text)
       SELECT * FROM unnest($1::text[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
       ON CONFLICT (tool_use_id) DO UPDATE
         SET action_kind = COALESCE(tool_call.action_kind, EXCLUDED.action_kind),
             input_text = COALESCE(tool_call.input_text, EXCLUDED.input_text)
         WHERE (tool_call.action_kind IS NULL AND EXCLUDED.action_kind IS NOT NULL)
            OR (tool_call.input_text IS NULL AND EXCLUDED.input_text IS NOT NULL)`,
      [
        tools.map((t) => t.tool_use_id), tools.map((t) => idMap.get(String(t.message_id))),
        tools.map((t) => t.name), tools.map((t) => t.file_path), tools.map((t) => t.skill_name),
        tools.map((t) => t.action_kind), tools.map(detail)
      ]
    )
  }

  // 6. 全文片段（依原本順序寫入，並先遮罩）
  const parts = (await source.query(`SELECT message_id, line_uuid, content FROM message_part WHERE message_id = ANY($1::bigint[]) ORDER BY seq`, [srcIds])).rows
  if (parts.length > 0) {
    await target.query(
      `INSERT INTO message_part (message_id, line_uuid, content)
       SELECT * FROM unnest($1::bigint[], $2::text[], $3::text[])
       ON CONFLICT (message_id, line_uuid) DO NOTHING`,
      [parts.map((p) => idMap.get(String(p.message_id))), parts.map((p) => p.line_uuid), parts.map((p) => mask(p.content))]
    )
  }
  return inserted.rowCount ?? 0
}

// ---- 狀態管理：同一時間只允許一個遷移 ----

export class TransferManager {
  status: TransferStatus = {
    state: 'idle', sessionsTotal: 0, sessionsDone: 0, messagesCopied: 0, startedAt: null, finishedAt: null, error: null, source: null
  }
  private running = false

  get isRunning(): boolean {
    return this.running
  }

  /**
   * 開始遷移。來源是記下的原本本機連線；目標是目前連線的共用資料庫。
   * 回傳的 Promise 在遷移結束時 resolve（失敗時狀態為 failed，不丟錯）。
   */
  async run(args: { previousLocal: PreviousLocalDb | undefined; targetHost: string; target: pg.Pool; onChange?: (s: TransferStatus) => void }): Promise<TransferStatus> {
    const emit = () => args.onChange?.({ ...this.status })
    if (this.running) throw new Error('遷移進行中，請稍後再試')
    const prev = args.previousLocal
    if (isLocalHost(args.targetHost)) throw new Error('目前連線的是本機資料庫，不需要遷移。請先在連線設定切換到共用資料庫。')
    if (!prev) throw new Error('找不到原本的本機資料庫連線紀錄，無法遷移。')

    this.running = true
    this.status = {
      state: 'running', sessionsTotal: 0, sessionsDone: 0, messagesCopied: 0,
      startedAt: new Date().toISOString(), finishedAt: null, error: null,
      source: { host: prev.host, port: prev.port, database: prev.database }
    }
    emit()
    const source = new pg.Pool({ host: prev.host, port: prev.port, user: prev.user, password: prev.password, database: prev.database, max: 2, connectionTimeoutMillis: 5000 })
    try {
      await transferHistory({
        source,
        target: args.target,
        onProgress: (p) => {
          this.status = { ...this.status, ...p }
          emit()
        }
      })
      this.status = { ...this.status, state: 'done', finishedAt: new Date().toISOString() }
    } catch (e) {
      this.status = { ...this.status, state: 'failed', finishedAt: new Date().toISOString(), error: (e as Error).message.replace(/password[^\s]*/gi, '***').slice(0, 300) }
    } finally {
      this.running = false
      await source.end().catch(() => {})
    }
    emit()
    return this.status
  }
}
