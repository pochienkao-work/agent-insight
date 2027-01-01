import type pg from 'pg'
import type {
  ChangedFile,
  ListSessionsParams,
  SearchHit,
  SearchParams,
  SearchResult,
  SessionDetail,
  SessionMessage,
  SessionOutputs,
  SessionSummary
} from '../../shared/stats'
import { scopeSql, type QueryScope } from './scope'
import { resolveRange } from './time'

type Db = pg.Pool | pg.PoolClient

const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v))
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null)

const clamp = (v: number | undefined, def: number, max: number) =>
  Math.min(max, Math.max(1, Math.floor(Number.isFinite(v as number) ? (v as number) : def)))

/** 將使用者輸入的關鍵字轉為 ILIKE 的字面比對（跳脫 % _ \） */
export function likePattern(q: string): string {
  return '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%'
}

const SESSION_SELECT = `
  SELECT s.session_id, s.source, s.title, s.is_subagent, s.agent_name, s.parent_session_id, s.first_ts, s.last_ts, p.id AS project_id, p.folder_key, p.display_path,
         (SELECT count(*) FROM message m WHERE m.session_id = s.session_id) AS messages,
         (SELECT coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0)
            FROM usage u JOIN message m ON m.id = u.message_id WHERE m.session_id = s.session_id) AS tokens,
         EXISTS (SELECT 1 FROM usage u JOIN message m ON m.id = u.message_id WHERE m.session_id = s.session_id) AS has_tokens,
         (SELECT count(DISTINCT t.file_path) FROM tool_call t JOIN message m ON m.id = t.message_id
            WHERE m.session_id = s.session_id AND t.file_path IS NOT NULL) AS changed_files
  FROM session s JOIN project p ON p.id = s.project_id`

const toSummary = (r: any): SessionSummary => ({
  sessionId: r.session_id,
  source: r.source,
  title: r.title,
  projectId: n(r.project_id),
  folderKey: r.folder_key,
  displayPath: r.display_path,
  firstTs: iso(r.first_ts),
  lastTs: iso(r.last_ts),
  messages: n(r.messages),
  tokens: n(r.tokens),
  hasTokens: !!r.has_tokens,
  changedFiles: n(r.changed_files),
  isSubagent: !!r.is_subagent,
  agentName: r.agent_name,
  parentSessionId: r.parent_session_id
})

/** 提問歷史／Session 產出的清單：依最後活動時間由新到舊；只含本人本機的資料，可再限定來源 */
export async function listSessions(
  db: Db,
  params: ListSessionsParams = {},
  now = new Date(),
  scope: QueryScope = { source: params.source }
): Promise<SessionSummary[]> {
  const range = resolveRange(params.range ?? 'all', now)
  const args: unknown[] = [range.from, range.to, clamp(params.limit, 50, 200), Math.max(0, Math.floor(params.offset ?? 0))]
  const sc = scopeSql('s', args.length + 1, { ...scope, source: scope.source ?? params.source })
  args.push(...sc.params)
  let where = `WHERE s.last_ts >= $1 AND s.last_ts < $2 AND ${sc.sql}`
  if (params.projectId !== undefined) {
    args.push(params.projectId)
    where += ` AND p.id = $${args.length}`
  }
  const r = await db.query(`${SESSION_SELECT} ${where} ORDER BY s.last_ts DESC NULLS LAST LIMIT $3 OFFSET $4`, args)
  return r.rows.map(toSummary)
}

/** 取單一 session 的摘要；不屬於本人本機的 session 回傳 null（不論來源） */
export async function getSessionSummary(db: Db, sessionId: string, scope: QueryScope = {}): Promise<SessionSummary | null> {
  const sc = scopeSql('s', 2, { ...scope, source: undefined })
  const r = await db.query(`${SESSION_SELECT} WHERE s.session_id = $1 AND ${sc.sql}`, [sessionId, ...sc.params])
  return r.rows[0] ? toSummary(r.rows[0]) : null
}

/** FR-07：關鍵字搜尋提問與 AI 回應全文。關鍵字空白時回傳最近的訊息。 */
export async function searchMessages(
  db: Db,
  params: SearchParams,
  now = new Date(),
  scope: QueryScope = { source: params.source }
): Promise<SearchResult> {
  const q = (params.q ?? '').trim()
  const range = resolveRange(params.range ?? 'all', now)
  const limit = clamp(params.limit, 20, 100)
  const offset = Math.max(0, Math.floor(params.offset ?? 0))

  const args: unknown[] = [range.from, range.to]
  if (q) args.push(likePattern(q))
  const sc = scopeSql('s', args.length + 1, { ...scope, source: scope.source ?? params.source })
  args.push(...sc.params)
  const base = `
    FROM message_part p
    JOIN message m ON m.id = p.message_id
    JOIN session s ON s.session_id = m.session_id
    JOIN project pr ON pr.id = s.project_id
    WHERE m.ts >= $1 AND m.ts < $2 ${q ? "AND p.content ILIKE $3 ESCAPE '\\'" : ''} AND ${sc.sql}`

  const total = await db.query(`SELECT count(DISTINCT m.id) AS c ${base}`, args)
  const rows = await db.query(
    `SELECT * FROM (
       SELECT DISTINCT ON (m.id) m.id AS message_id, m.role, m.ts, s.session_id, s.source, s.title, pr.id AS project_id,
              pr.folder_key, pr.display_path, p.content
       ${base}
       ORDER BY m.id, p.seq
     ) x ORDER BY ts DESC, message_id DESC LIMIT ${limit} OFFSET ${offset}`,
    args
  )
  const needle = q.toLowerCase()
  const hits: SearchHit[] = rows.rows.map((r) => ({
    messageId: n(r.message_id),
    source: r.source,
    role: r.role,
    ts: new Date(r.ts).toISOString(),
    sessionId: r.session_id,
    sessionTitle: r.title,
    projectId: n(r.project_id),
    folderKey: r.folder_key,
    displayPath: r.display_path,
    snippet: makeSnippet(r.content, needle)
  }))
  return { total: n(total.rows[0].c), hits }
}

/** 取命中位置前後的片段；沒有關鍵字時取開頭 */
export function makeSnippet(content: string, needleLower: string, radius = 60): string {
  const flat = content.replace(/\s+/g, ' ').trim()
  const idx = needleLower ? flat.toLowerCase().indexOf(needleLower) : -1
  if (idx < 0) return flat.length > radius * 2 ? flat.slice(0, radius * 2) + '…' : flat
  const start = Math.max(0, idx - radius)
  const end = Math.min(flat.length, idx + needleLower.length + radius)
  return (start > 0 ? '…' : '') + flat.slice(start, end) + (end < flat.length ? '…' : '')
}

/** 單一 session 的完整對話（提問與回應全文）；不屬於本人本機的 session 回傳 null */
export async function getSessionDetail(db: Db, sessionId: string, scope: QueryScope = {}): Promise<SessionDetail | null> {
  const session = await getSessionSummary(db, sessionId, scope)
  if (!session) return null
  const r = await db.query(
    `SELECT m.id, m.role, m.ts, m.model, m.skill, m.command, m.sidechain,
            coalesce((SELECT string_agg(p.content, E'\\n' ORDER BY p.seq) FROM message_part p WHERE p.message_id = m.id), '') AS text
     FROM message m WHERE m.session_id = $1 ORDER BY m.ts, m.id`,
    [sessionId]
  )
  const messages: SessionMessage[] = r.rows.map((x) => ({
    messageId: n(x.id),
    role: x.role,
    ts: new Date(x.ts).toISOString(),
    model: x.model,
    skill: x.skill,
    command: x.command,
    sidechain: x.sidechain,
    text: x.text,
    toolCalls: []
  }))
  // 超過保存期限但尚未清除的指令也不顯示
  const tools = await db.query(
    `SELECT t.message_id, t.name, t.file_path, t.skill_name, t.action_kind,
            CASE WHEN m.ts >= now() - make_interval(days => (SELECT detail_days FROM retention_setting WHERE id = 1))
                 THEN t.input_text END AS input
     FROM tool_call t JOIN message m ON m.id = t.message_id
     WHERE m.session_id = $1 ORDER BY m.ts, m.id, length(t.tool_use_id), t.tool_use_id`,
    [sessionId]
  )
  const byId = new Map(messages.map((x) => [x.messageId, x]))
  for (const t of tools.rows) {
    byId.get(n(t.message_id))?.toolCalls!.push({
      name: t.name, filePath: t.file_path, skillName: t.skill_name, actionKind: t.action_kind, input: t.input
    })
  }
  // 主／子對話連結：同樣只限本人本機
  const sc = scopeSql('s', 2, { ...scope, source: undefined })
  const link = (x: any) => ({ sessionId: x.session_id, title: x.title, agentName: x.agent_name })
  const linkSql = (where: string) => `SELECT s.session_id, s.title, s.agent_name FROM session s WHERE ${where} AND ${sc.sql} ORDER BY s.first_ts, s.session_id`
  const parent = session.parentSessionId
    ? (await db.query(linkSql('s.session_id = $1'), [session.parentSessionId, ...sc.params])).rows.map(link)[0] ?? null
    : null
  const children = (await db.query(linkSql('s.parent_session_id = $1'), [sessionId, ...sc.params])).rows.map(link)
  return { session, messages, parent, children }
}

/** FR-08：由 Edit / Write 等工具呼叫推算的檔案變更清單；不屬於本人本機的 session 回傳 null */
export async function getSessionOutputs(db: Db, sessionId: string, scope: QueryScope = {}): Promise<SessionOutputs | null> {
  const session = await getSessionSummary(db, sessionId, scope)
  if (!session) return null
  const r = await db.query(
    `SELECT t.file_path, array_agg(DISTINCT t.name ORDER BY t.name) AS tools, count(*) AS changes,
            min(m.ts) AS first_ts, max(m.ts) AS last_ts
     FROM tool_call t JOIN message m ON m.id = t.message_id
     WHERE m.session_id = $1 AND t.file_path IS NOT NULL
     GROUP BY t.file_path ORDER BY max(m.ts) DESC, t.file_path`,
    [sessionId]
  )
  const files: ChangedFile[] = r.rows.map((x) => ({
    filePath: x.file_path,
    tools: x.tools,
    changes: n(x.changes),
    firstTs: new Date(x.first_ts).toISOString(),
    lastTs: new Date(x.last_ts).toISOString()
  }))
  return { session, files }
}
