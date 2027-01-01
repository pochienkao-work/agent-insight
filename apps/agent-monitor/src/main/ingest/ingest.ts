import type pg from 'pg'
import type { BackfillEvent, ParsedLine, SessionTitleEvent, SubagentEvent, ToolCallRecord, UsageRecord } from '../parser/transcript'
import { SOURCE_CLAUDE_CODE } from '../parser/transcript'
import { SOURCE_ANTIGRAVITY } from '../../shared/sources'
import type { IngestStats } from '../../shared/scan'
import { getIdentity, type Identity } from '../identity'
import type { Masker } from '../privacy/mask'
import { toolInputText } from '../privacy/tool-input'
import { detailCutoffMs } from './detail'

export type { IngestStats }

type Db = pg.Pool | pg.PoolClient | pg.Client

export interface IngestContext {
  /** ~/.claude/projects 底下的資料夾名稱 */
  folderKey: string
  /** 是否來自 <session>/subagents/ 之下的檔案 */
  subagentFile: boolean
  /** 來源 Agent（預設 claude-code） */
  source?: string
  /** 資料所屬的使用者與電腦（預設為目前登入者） */
  identity?: Identity
  /** 寫入前遮罩敏感資料（共用資料庫時啟用；本機資料庫不遮罩） */
  mask?: Masker
}

export const emptyStats = (): IngestStats => ({
  assistantFragments: 0,
  messagesNew: 0,
  promptsNew: 0,
  usageNew: 0,
  toolCallsNew: 0,
  partsNew: 0,
  invalidLines: 0,
  ignoredLines: 0
})

export function addStats(a: IngestStats, b: IngestStats): IngestStats {
  const out = emptyStats()
  for (const k of Object.keys(out) as (keyof IngestStats)[]) out[k] = a[k] + b[k]
  return out
}

interface MsgAgg {
  sessionId: string
  externalId: string
  role: 'user' | 'assistant'
  tsMs: number
  ts: string
  model?: string
  skill?: string
  requestId?: string
  command?: string
  sidechain: boolean
  usage?: UsageRecord
  toolCalls: Map<string, ToolCallRecord>
  parts: Map<string, string>
}

interface SessionAgg {
  firstMs: number
  lastMs: number
  first: string
  last: string
  title?: string
  titleOrigin?: 'ai' | 'custom'
}

const SYNTHETIC_MODEL = '<synthetic>'

/**
 * 把一批解析後的事件寫入資料庫。全部使用 ON CONFLICT，所以重複寫入同一批資料不會產生重複列（冪等）。
 * 呼叫端負責交易（BEGIN / COMMIT），以便和 scan_state 的更新放在同一個交易內。
 */
export async function ingestBatch(db: Db, ctx: IngestContext, events: ParsedLine[]): Promise<IngestStats> {
  const stats = emptyStats()
  const source = ctx.source ?? SOURCE_CLAUDE_CODE
  const id = ctx.identity ?? getIdentity()
  const mask: Masker = ctx.mask ?? ((t) => t)
  const messages = new Map<string, MsgAgg>()
  const sessions = new Map<string, SessionAgg>()
  const backfills: BackfillEvent[] = []
  const subagents = new Map<string, SubagentEvent>()
  const titles = new Map<string, SessionTitleEvent>()
  let displayPath: string | undefined

  const touchSession = (sessionId: string, ts: string) => {
    const ms = Date.parse(ts)
    const s = sessions.get(sessionId)
    if (!s) sessions.set(sessionId, { firstMs: ms, lastMs: ms, first: ts, last: ts })
    else {
      if (ms < s.firstMs) ((s.firstMs = ms), (s.first = ts))
      if (ms > s.lastMs) ((s.lastMs = ms), (s.last = ts))
    }
  }

  for (const ev of events) {
    switch (ev.kind) {
      case 'invalid':
        stats.invalidLines++
        break
      case 'ignored':
        stats.ignoredLines++
        break
      case 'title': {
        const s = sessions.get(ev.sessionId) ?? { firstMs: Infinity, lastMs: -Infinity, first: '', last: '' }
        // custom 優先；同為 ai 時以最後一筆為準
        if (!(s.titleOrigin === 'custom' && ev.origin === 'ai')) {
          s.title = mask(ev.title)
          s.titleOrigin = ev.origin
        }
        sessions.set(ev.sessionId, s)
        break
      }
      case 'backfill':
        backfills.push(ev)
        break
      case 'session-title':
        titles.set(ev.sessionId, ev)
        break
      case 'subagent':
        subagents.set(ev.sessionId, ev)
        break
      case 'prompt': {
        // subagent 內的 user 行是主 AI 派工的指示，不是使用者提問
        if ((ev.sidechain || ctx.subagentFile) && !ev.keepSidechain) {
          stats.ignoredLines++
          break
        }
        displayPath ??= ev.cwd
        touchSession(ev.sessionId, ev.timestamp)
        const key = `${ev.sessionId}\u0000${ev.lineUuid}`
        if (!messages.has(key)) {
          messages.set(key, {
            sessionId: ev.sessionId,
            externalId: ev.lineUuid,
            role: 'user',
            tsMs: Date.parse(ev.timestamp),
            ts: ev.timestamp,
            command: ev.command,
            sidechain: ev.sidechain,
            toolCalls: new Map(),
            parts: new Map([[ev.lineUuid, mask(ev.text)]])
          })
        }
        break
      }
      case 'assistant': {
        stats.assistantFragments++
        displayPath ??= ev.cwd
        touchSession(ev.sessionId, ev.timestamp)
        const key = `${ev.sessionId}\u0000${ev.messageId}`
        let m = messages.get(key)
        const ms = Date.parse(ev.timestamp)
        if (!m) {
          m = {
            sessionId: ev.sessionId,
            externalId: ev.messageId,
            role: 'assistant',
            tsMs: ms,
            ts: ev.timestamp,
            sidechain: ev.sidechain || ctx.subagentFile,
            toolCalls: new Map(),
            parts: new Map()
          }
          messages.set(key, m)
        } else if (ms < m.tsMs) {
          m.tsMs = ms
          m.ts = ev.timestamp
        }
        m.model ??= ev.model
        m.skill ??= ev.skill
        m.requestId ??= ev.requestId
        m.usage ??= ev.usage
        m.sidechain ||= ev.sidechain || ctx.subagentFile
        for (const t of ev.toolCalls) m.toolCalls.set(t.toolUseId, t)
        if (ev.text) m.parts.set(ev.lineUuid, mask(ev.text))
        break
      }
    }
  }

  /** 寫完本批訊息後（或本批沒有訊息時）套用：補 model／用量與子 Agent 關聯 */
  const finish = async (): Promise<IngestStats> => {
    stats.usageNew += await applyBackfills(db, source, backfills)
    await applySubagents(db, source, [...subagents.values()], mask)
    await applyTitles(db, source, [...titles.values()], mask)
    return stats
  }

  if (sessions.size === 0 && messages.size === 0) return finish()

  // 1. 專案（資料夾）
  const proj = await db.query(
    `INSERT INTO project (folder_key, display_path, source, os_user, hostname) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (hostname, os_user, source, folder_key)
     DO UPDATE SET display_path = COALESCE(project.display_path, excluded.display_path)
     RETURNING id`,
    [ctx.folderKey, displayPath ?? null, source, id.osUser, id.hostname]
  )
  const projectId = proj.rows[0].id as string

  // 2. session
  const sIds = [...sessions.keys()]
  const sAgg = sIds.map((id) => sessions.get(id)!)
  await db.query(
    `INSERT INTO session (session_id, project_id, title, title_origin, first_ts, last_ts, source, os_user, hostname)
     SELECT id, $2::bigint, title, origin, first_ts, last_ts, $7::text, $8::text, $9::text
     FROM unnest($1::text[], $3::text[], $4::text[], $5::timestamptz[], $6::timestamptz[]) AS t(id, title, origin, first_ts, last_ts)
     ON CONFLICT (session_id) DO UPDATE SET
       title = CASE
         WHEN excluded.title IS NULL THEN session.title
         WHEN session.title_origin = 'custom' AND excluded.title_origin IS DISTINCT FROM 'custom' THEN session.title
         ELSE excluded.title END,
       title_origin = CASE
         WHEN excluded.title IS NULL THEN session.title_origin
         WHEN session.title_origin = 'custom' AND excluded.title_origin IS DISTINCT FROM 'custom' THEN session.title_origin
         ELSE excluded.title_origin END,
       first_ts = LEAST(session.first_ts, excluded.first_ts),
       last_ts = GREATEST(session.last_ts, excluded.last_ts)`,
    [
      sIds,
      projectId,
      sAgg.map((s) => s.title ?? null),
      sAgg.map((s) => s.titleOrigin ?? null),
      sAgg.map((s) => s.first || null),
      sAgg.map((s) => s.last || null),
      source,
      id.osUser,
      id.hostname
    ]
  )

  const list = [...messages.values()]
  if (list.length === 0) return finish()

  // 3. 訊息（去重鍵 session_id + external_id）
  const msgRes = await db.query(
    `INSERT INTO message (session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::text[], $6::text[], $7::text[], $8::text[], $9::boolean[], $10::text[])
     ON CONFLICT (session_id, external_id) DO UPDATE SET
       ts = LEAST(message.ts, excluded.ts),
       model = COALESCE(message.model, excluded.model),
       skill = COALESCE(message.skill, excluded.skill),
       request_id = COALESCE(message.request_id, excluded.request_id),
       command = COALESCE(message.command, excluded.command),
       sidechain = message.sidechain OR excluded.sidechain
     RETURNING id, session_id, external_id, (xmax = 0) AS inserted`,
    [
      list.map((m) => m.sessionId),
      list.map((m) => m.externalId),
      list.map((m) => m.role),
      list.map((m) => m.ts),
      list.map((m) => m.model ?? null),
      list.map((m) => m.skill ?? null),
      list.map((m) => m.requestId ?? null),
      list.map((m) => m.command ?? null),
      list.map((m) => m.sidechain),
      list.map(() => source)
    ]
  )
  const idOf = new Map<string, string>()
  for (const r of msgRes.rows) {
    idOf.set(`${r.session_id}\u0000${r.external_id}`, r.id)
    if (r.inserted) {
      stats.messagesNew++
      const m = messages.get(`${r.session_id}\u0000${r.external_id}`)
      if (m?.role === 'user' && !m.sidechain) stats.promptsNew++
    }
  }

  // 4. usage（每則訊息一筆；<synthetic> 模型用量為 0，略過）
  const u = list.filter((m) => m.usage && m.model !== SYNTHETIC_MODEL)
  if (u.length > 0) {
    stats.usageNew += await insertUsage(
      db,
      source,
      u.map((m) => ({ messageId: idOf.get(`${m.sessionId}\u0000${m.externalId}`)!, usage: m.usage! }))
    )
  }

  // 5. 工具呼叫
  const tc: { mid: string; t: ToolCallRecord; input: string | null }[] = []
  const cutoff = list.some((m) => [...m.toolCalls.values()].some((t) => t.input !== undefined))
    ? await detailCutoffMs(db, id)
    : Number.POSITIVE_INFINITY
  for (const m of list) {
    const mid = idOf.get(`${m.sessionId}\u0000${m.externalId}`)!
    for (const t of m.toolCalls.values()) tc.push({ mid, t, input: m.tsMs >= cutoff ? (toolInputText(t.name, t.input) ?? null) : null })
  }
  if (tc.length > 0) {
    const r = await db.query(
      `INSERT INTO tool_call (tool_use_id, message_id, name, file_path, skill_name, action_kind, input_text)
       SELECT * FROM unnest($1::text[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
       ON CONFLICT (tool_use_id) DO UPDATE
         SET file_path = COALESCE(tool_call.file_path, EXCLUDED.file_path),
             action_kind = COALESCE(tool_call.action_kind, EXCLUDED.action_kind),
             input_text = COALESCE(tool_call.input_text, EXCLUDED.input_text)
         WHERE (tool_call.file_path IS NULL AND EXCLUDED.file_path IS NOT NULL)
            OR (tool_call.action_kind IS NULL AND EXCLUDED.action_kind IS NOT NULL)
            OR (tool_call.input_text IS NULL AND EXCLUDED.input_text IS NOT NULL)`,
      [
        tc.map((x) => x.t.toolUseId),
        tc.map((x) => x.mid),
        tc.map((x) => x.t.name),
        tc.map((x) => x.t.filePath ?? null),
        tc.map((x) => x.t.skillName ?? null),
        tc.map((x) => x.t.actionKind ?? null),
        tc.map((x) => x.input)
      ]
    )
    stats.toolCallsNew += r.rowCount ?? 0
  }

  // 6. 全文片段
  const parts: { mid: string; uuid: string; text: string }[] = []
  for (const m of list) {
    const mid = idOf.get(`${m.sessionId}\u0000${m.externalId}`)!
    for (const [uuid, text] of m.parts) parts.push({ mid, uuid, text })
  }
  if (parts.length > 0) {
    const r = await db.query(
      `INSERT INTO message_part (message_id, line_uuid, content)
       SELECT * FROM unnest($1::bigint[], $2::text[], $3::text[])
       ON CONFLICT (message_id, line_uuid) DO NOTHING`,
      [parts.map((p) => p.mid), parts.map((p) => p.uuid), parts.map((p) => p.text)]
    )
    stats.partsNew += r.rowCount ?? 0
  }

  return finish()
}

/**
 * 寫入用量（每則訊息一筆），回傳新增筆數。
 * Antigravity 的用量來自 .db，重試中的生成會逐步累加，所以較大的值覆蓋較小的值；其他來源以第一次寫入為準。
 */
async function insertUsage(db: Db, source: string, rows: { messageId: string; usage: UsageRecord }[]): Promise<number> {
  if (rows.length === 0) return 0
  const conflict =
    source === SOURCE_ANTIGRAVITY
      ? `DO UPDATE SET input_tokens = GREATEST(usage.input_tokens, excluded.input_tokens),
           output_tokens = GREATEST(usage.output_tokens, excluded.output_tokens),
           cache_read_tokens = GREATEST(usage.cache_read_tokens, excluded.cache_read_tokens)
         WHERE excluded.input_tokens > usage.input_tokens OR excluded.output_tokens > usage.output_tokens
            OR excluded.cache_read_tokens > usage.cache_read_tokens`
      : 'DO NOTHING'
  const r = await db.query(
    `INSERT INTO usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens)
     SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::bigint[], $4::bigint[], $5::bigint[])
     ON CONFLICT (message_id) ${conflict}
     RETURNING (xmax = 0) AS inserted`,
    [
      rows.map((x) => x.messageId),
      rows.map((x) => x.usage.inputTokens),
      rows.map((x) => x.usage.outputTokens),
      rows.map((x) => x.usage.cacheCreationTokens),
      rows.map((x) => x.usage.cacheReadTokens)
    ]
  )
  return r.rows.filter((x) => x.inserted).length
}

async function applyBackfills(db: Db, source: string, events: BackfillEvent[]): Promise<number> {
  if (events.length === 0) return 0
  const keys = [events.map((e) => e.sessionId), events.map((e) => e.messageId)]
  await db.query(
    `UPDATE message m SET model = t.model
     FROM unnest($1::text[], $2::text[], $3::text[]) AS t(sid, ext, model)
     WHERE m.session_id = t.sid AND m.external_id = t.ext AND m.source = $4 AND m.model IS NULL AND t.model IS NOT NULL`,
    [...keys, events.map((e) => e.model ?? null), source]
  )
  const found = await db.query(
    `SELECT m.id, m.session_id, m.external_id FROM unnest($1::text[], $2::text[]) AS t(sid, ext)
     JOIN message m ON m.session_id = t.sid AND m.external_id = t.ext AND m.source = $3`,
    [...keys, source]
  )
  const idOf = new Map<string, string>(found.rows.map((r) => [`${r.session_id}\u0000${r.external_id}`, r.id]))
  const rows = events.flatMap((e) => {
    const id = idOf.get(`${e.sessionId}\u0000${e.messageId}`)
    return id && e.usage ? [{ messageId: id, usage: e.usage }] : []
  })
  return insertUsage(db, source, rows)
}

async function applySubagents(db: Db, source: string, events: SubagentEvent[], mask: Masker): Promise<void> {
  for (const e of events) {
    const r = await db.query(
      `UPDATE session SET is_subagent = true, parent_session_id = $2, agent_name = $3
       WHERE session_id = $1 AND source = $4`,
      [e.sessionId, e.parentSessionId, e.agentName ? mask(e.agentName) : null, source]
    )
    if (r.rowCount) await db.query('UPDATE message SET sidechain = true WHERE session_id = $1 AND NOT sidechain', [e.sessionId])
  }
}

const TITLE_LIMIT = 80

/** 先遮罩再限長；使用者自訂的標題不覆蓋 */
async function applyTitles(db: Db, source: string, events: SessionTitleEvent[], mask: Masker): Promise<void> {
  for (const e of events) {
    const chars = Array.from(mask(e.title).replace(/\u0000/g, ''))
    const title = chars.length > TITLE_LIMIT ? chars.slice(0, TITLE_LIMIT - 1).join('') + '…' : chars.join('')
    if (!title) continue
    await db.query(
      `UPDATE session SET title = $2, title_origin = 'ai'
       WHERE session_id = $1 AND source = $3 AND title_origin IS DISTINCT FROM 'custom' AND title IS DISTINCT FROM $2`,
      [e.sessionId, title, source]
    )
  }
}
