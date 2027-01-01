import type pg from 'pg'
import type {
  HeatCell,
  HourlyPoint,
  HourlyStats,
  ModelStat,
  ProjectStat,
  SkillInvocation,
  SkillRow,
  SkillStats,
  SourceStat,
  TokenStats,
  ToolRow,
  UsageEstimate
} from '../../shared/stats'
import { sourceRank, scopeSql, type QueryScope } from './scope'
import type { TimeRange } from './time'

type Db = pg.Pool | pg.PoolClient

const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v))

const SYNTHETIC = '<synthetic>'

/**
 * 範圍內（本人、本機，可再限定來源）的 AI 回應，搭配「訊息發生當下生效的單價」（effective_from <= 訊息時間 的最新一筆）。
 * 沒有 token 用量的回應（例如 Gemini、Copilot）也會列入（has_usage = false），計入回應次數但不計 token 與費用。
 * 改價後舊資料仍以舊價計算；沒有單價的模型 price_id 為 NULL，費用不計入並另外計數。
 * 沒有本身單價但有管理者設定的單價對應（model_alias）者，另算 est_cost，一律視為估算，不併入 cost。
 * 參數：$1、$2 為時間範圍，$3 起為 scopeSql 的三個參數。
 */
function pricedUsage(scope?: QueryScope): { sql: string; params: unknown[] } {
  const sc = scopeSql('sc', 3, scope)
  return {
    params: sc.params,
    sql: `
  SELECT m.id, m.model, m.ts, m.session_id, sc.source, sc.project_id,
         (u.message_id IS NOT NULL) AS has_usage,
         coalesce(u.input_tokens, 0) AS i, coalesce(u.output_tokens, 0) AS o,
         coalesce(u.cache_creation_tokens, 0) AS cc, coalesce(u.cache_read_tokens, 0) AS cr,
         p.id AS price_id,
         CASE WHEN p.id IS NULL THEN NULL ELSE
           (u.input_tokens * p.input_per_mtok + u.output_tokens * p.output_per_mtok
            + u.cache_creation_tokens * p.cache_write_per_mtok + u.cache_read_tokens * p.cache_read_per_mtok) / 1000000.0
         END AS cost,
         ep.id AS est_price_id,
         CASE WHEN ep.id IS NULL THEN NULL ELSE
           (u.input_tokens * ep.input_per_mtok + u.output_tokens * ep.output_per_mtok
            + u.cache_creation_tokens * ep.cache_write_per_mtok + u.cache_read_tokens * ep.cache_read_per_mtok) / 1000000.0
         END AS est_cost
  FROM message m
  JOIN session sc ON sc.session_id = m.session_id AND ${sc.sql}
  LEFT JOIN usage u ON u.message_id = m.id
  LEFT JOIN LATERAL (
    SELECT mp.* FROM model_price mp
    WHERE u.message_id IS NOT NULL AND mp.model = m.model AND mp.effective_from <= m.ts
    ORDER BY mp.effective_from DESC LIMIT 1
  ) p ON true
  LEFT JOIN LATERAL (
    SELECT ma.priced_as FROM model_alias ma
    WHERE u.message_id IS NOT NULL AND p.id IS NULL AND ma.model = m.model AND ma.effective_from <= m.ts
    ORDER BY ma.effective_from DESC LIMIT 1
  ) al ON true
  LEFT JOIN LATERAL (
    SELECT mp.* FROM model_price mp
    WHERE al.priced_as IS NOT NULL AND mp.model = al.priced_as AND mp.effective_from <= m.ts
    ORDER BY mp.effective_from DESC LIMIT 1
  ) ep ON true
  WHERE m.ts >= $1 AND m.ts < $2 AND m.role = 'assistant' AND coalesce(m.model, '') <> '${SYNTHETIC}'`
  }
}

const tokenSums = `
  coalesce(sum(i), 0) AS input, coalesce(sum(o), 0) AS output,
  coalesce(sum(cc), 0) AS cache_creation, coalesce(sum(cr), 0) AS cache_read,
  coalesce(sum(i + o + cc + cr), 0) AS total,
  count(*) AS messages,
  coalesce(sum(cost), 0) AS cost_usd,
  count(*) FILTER (WHERE has_usage AND price_id IS NULL AND est_price_id IS NULL) AS unpriced,
  count(*) FILTER (WHERE has_usage AND est_price_id IS NOT NULL) AS estimated,
  coalesce(sum(est_cost), 0) AS estimated_cost_usd,
  count(*) FILTER (WHERE has_usage AND price_id IS NOT NULL) AS priced,
  count(*) FILTER (WHERE has_usage) AS with_usage,
  count(*) FILTER (WHERE NOT has_usage) AS no_usage`

function counts(r: any) {
  return {
    input: n(r.input),
    output: n(r.output),
    cacheCreation: n(r.cache_creation),
    cacheRead: n(r.cache_read),
    total: n(r.total),
    costUsd: n(r.cost_usd),
    unpricedMessages: n(r.unpriced),
    costAvailable: n(r.priced) > 0,
    costIncomplete: n(r.unpriced) > 0 || n(r.no_usage) > 0 || n(r.estimated) > 0,
    estimatedCostUsd: n(r.estimated_cost_usd),
    estimatedMessages: n(r.estimated)
  }
}

/** FR-04：token 與費用（總計、依模型、依來源 Agent） */
export async function getTokenStats(db: Db, range: TimeRange, scope?: QueryScope): Promise<TokenStats> {
  const pu = pricedUsage(scope)
  const params = [range.from, range.to, ...pu.params]
  const total = await db.query(`WITH b AS (${pu.sql}) SELECT ${tokenSums} FROM b`, params)
  const byModel = await db.query(
    `WITH b AS (${pu.sql}) SELECT coalesce(model, '(未知)') AS model, ${tokenSums} FROM b GROUP BY model ORDER BY total DESC`,
    params
  )
  const bySource = await getSourceStats(db, range, scope)
  const noTokenSources = bySource.filter((s) => !s.hasTokens).map((s) => s.source)
  const t = total.rows[0]
  const totals = { ...counts(t), messages: n(t.messages) }
  // 有來源完全沒有 token 紀錄時，合併費用不完整
  if (noTokenSources.length > 0) totals.costIncomplete = true
  return {
    range: { from: range.from.toISOString(), to: range.to.toISOString() },
    totals,
    byModel: byModel.rows.map((r): ModelStat => ({ model: r.model, messages: n(r.messages), ...counts(r) })),
    bySource,
    noTokenSources
  }
}

/**
 * 估算 token（chars_v1）：英數字元約 4 字元／token、CJK 約 1.5 字元／token。
 * 以 length（字元數）與 octet_length（UTF-8 位元組數）推得：CJK 每字 3 位元組，故 CJK 字數 ≈ (octet - length) / 2。
 * 這是粗估，誤差可能很大；僅供「沒有任何 token 紀錄」的來源參考，並且永遠與實測值分開呈現。
 */
export function estimateTokens(chars: number, octets: number): number {
  if (chars <= 0) return 0
  const cjk = Math.min(chars, Math.max(0, (octets - chars) / 2))
  return Math.ceil((chars - cjk) / 4 + cjk / 1.5)
}

/** 沒有 token 紀錄的來源：依已保存的提問與（無用量的）回應文字推估。其他來源不產生估算 */
async function getUsageEstimates(db: Db, range: TimeRange, scope: QueryScope | undefined, sources: string[]): Promise<Map<string, UsageEstimate>> {
  const out = new Map<string, UsageEstimate>()
  if (sources.length === 0) return out
  const sc = scopeSql('sc', 4, scope)
  const r = await db.query(
    `SELECT sc.source,
            coalesce(sum(length(p.content)) FILTER (WHERE m.role = 'user'), 0) AS u_chars,
            coalesce(sum(octet_length(p.content)) FILTER (WHERE m.role = 'user'), 0) AS u_octets,
            coalesce(sum(length(p.content)) FILTER (WHERE m.role = 'assistant'), 0) AS a_chars,
            coalesce(sum(octet_length(p.content)) FILTER (WHERE m.role = 'assistant'), 0) AS a_octets,
            count(DISTINCT m.id) FILTER (WHERE m.role = 'assistant') AS a_msgs
     FROM message m
     JOIN session sc ON sc.session_id = m.session_id AND ${sc.sql}
     JOIN message_part p ON p.message_id = m.id
     LEFT JOIN usage u ON u.message_id = m.id
     WHERE m.ts >= $1 AND m.ts < $2 AND sc.source = ANY($3::text[]) AND u.message_id IS NULL
       AND coalesce(m.model, '') <> '${SYNTHETIC}'
     GROUP BY sc.source`,
    [range.from, range.to, sources, ...sc.params]
  )
  for (const x of r.rows) {
    const inputTokens = estimateTokens(n(x.u_chars), n(x.u_octets))
    const outputTokens = estimateTokens(n(x.a_chars), n(x.a_octets))
    if (inputTokens + outputTokens > 0) {
      out.set(x.source, { method: 'chars_v1', inputTokens, outputTokens, total: inputTokens + outputTokens, messages: n(x.a_msgs) })
    }
  }
  return out
}

/** 依來源 Agent 拆分：只含範圍內有訊息的來源，依固定順序排列 */
export async function getSourceStats(db: Db, range: TimeRange, scope?: QueryScope): Promise<SourceStat[]> {
  const pu = pricedUsage(scope)
  const params = [range.from, range.to, ...pu.params]
  const usage = await db.query(`WITH b AS (${pu.sql}) SELECT source, ${tokenSums} FROM b GROUP BY source`, params)
  const sc = scopeSql('sc', 3, scope)
  const activity = await db.query(
    `SELECT sc.source, count(*) FILTER (WHERE m.role = 'user' AND NOT m.sidechain) AS prompts, count(DISTINCT m.session_id) AS sessions
     FROM message m JOIN session sc ON sc.session_id = m.session_id AND ${sc.sql}
     WHERE m.ts >= $1 AND m.ts < $2 GROUP BY sc.source`,
    params
  )
  const bySource = new Map<string, SourceStat>()
  const blank = (source: string): SourceStat => ({
    source, messages: 0, prompts: 0, sessions: 0, input: 0, output: 0, cacheCreation: 0, cacheRead: 0, total: 0,
    costUsd: 0, unpricedMessages: 0, costAvailable: false, costIncomplete: false, hasTokens: false
  })
  for (const r of usage.rows) {
    bySource.set(r.source, { ...blank(r.source), ...counts(r), messages: n(r.messages), hasTokens: n(r.with_usage) > 0 })
  }
  for (const r of activity.rows) {
    const s = bySource.get(r.source) ?? blank(r.source)
    s.prompts = n(r.prompts)
    s.sessions = n(r.sessions)
    bySource.set(r.source, s)
  }
  // 沒有任何 token 紀錄的來源：附上獨立的估算（不改動上面的實測欄位）
  const estimates = await getUsageEstimates(db, range, scope, [...bySource.values()].filter((s) => !s.hasTokens).map((s) => s.source))
  for (const [source, est] of estimates) bySource.get(source)!.estimate = est
  return [...bySource.values()].sort((a, b) => sourceRank(a.source) - sourceRank(b.source) || a.source.localeCompare(b.source))
}

/** FR-04：各專案的 token 與費用占比（依總 token 由高到低；沒有 token 的來源也會列出） */
export async function getProjectStats(db: Db, range: TimeRange, limit?: number, scope?: QueryScope): Promise<ProjectStat[]> {
  const pu = pricedUsage(scope)
  const ps = scopeSql('p', 3 + pu.params.length, scope)
  const r = await db.query(
    `WITH b AS (${pu.sql}),
     agg AS (
       SELECT project_id, ${tokenSums}
       FROM b
       GROUP BY project_id
     ),
     proj AS (
       SELECT p.id AS project_id, p.folder_key, p.display_path, p.source, a.*,
              (SELECT count(DISTINCT s.session_id) FROM session s JOIN message m ON m.session_id = s.session_id
                WHERE s.project_id = p.id AND m.ts >= $1 AND m.ts < $2) AS sessions,
              (SELECT max(m.ts) FROM message m JOIN session s ON s.session_id = m.session_id
                WHERE s.project_id = p.id AND m.ts >= $1 AND m.ts < $2) AS last_ts
       FROM project p LEFT JOIN agg a ON a.project_id = p.id
       WHERE ${ps.sql}
     )
     SELECT * FROM proj WHERE sessions > 0
     ORDER BY coalesce(total, 0) DESC, sessions DESC, folder_key
     ${limit ? 'LIMIT ' + Math.max(1, Math.floor(limit)) : ''}`,
    [range.from, range.to, ...pu.params, ...ps.params]
  )
  return r.rows.map(
    (x): ProjectStat => ({
      projectId: n(x.project_id),
      source: x.source,
      folderKey: x.folder_key,
      displayPath: x.display_path,
      messages: n(x.messages),
      sessions: n(x.sessions),
      lastTs: x.last_ts ? new Date(x.last_ts).toISOString() : null,
      ...counts(x)
    })
  )
}

const CLAUDE = 'claude-code'

/**
 * FR-05：SKILL 使用比重（僅涵蓋 Claude 的回應）＋工具呼叫統計（各來源）。
 * 主要口徑：以 assistant 訊息的 attributionSkill 歸屬統計訊息數與 token 數；沒有歸屬者歸為「未使用 SKILL」。
 * 占比以 Claude 的 assistant 訊息為分母，所有列加總為 1。另外附上被呼叫次數（斜線指令加 Skill 工具）。
 * Codex、Gemini 沒有 attributionSkill：由讀取 SKILL.md（或 activate_skill）推斷，單獨篩選該來源時以「次數」呈現（basis = reads），
 * 沒有任何 SKILL 紀錄時退回原本的呈現（Codex 為工具呼叫，Gemini 只有次數與時段）；Copilot 沒有 SKILL 概念。
 */
export async function getSkillStats(db: Db, range: TimeRange, scope?: QueryScope): Promise<SkillStats> {
  const sc = scopeSql('sc', 3, scope)
  const params = [range.from, range.to, ...sc.params]
  const rows = await db.query(
    `SELECT m.skill AS skill, count(*) AS messages,
            coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0) AS tokens
     FROM message m JOIN session sc ON sc.session_id = m.session_id AND ${sc.sql} AND sc.source = '${CLAUDE}'
          LEFT JOIN usage u ON u.message_id = m.id
     WHERE m.role = 'assistant' AND m.ts >= $1 AND m.ts < $2
     GROUP BY m.skill ORDER BY messages DESC, m.skill NULLS LAST`,
    params
  )
  const totalMessages = rows.rows.reduce((s, r) => s + n(r.messages), 0)
  const skillRows: SkillRow[] = rows.rows.map((r) => ({
    skill: r.skill,
    messages: n(r.messages),
    tokens: n(r.tokens),
    share: totalMessages === 0 ? 0 : n(r.messages) / totalMessages
  }))

  const inv = await db.query(
    `SELECT skill, sum(slash) AS slash, sum(tool) AS tool FROM (
       SELECT m.command AS skill, 1 AS slash, 0 AS tool FROM message m
         JOIN session sc ON sc.session_id = m.session_id AND ${sc.sql} AND sc.source = '${CLAUDE}'
        WHERE m.role = 'user' AND NOT m.sidechain AND m.command IS NOT NULL AND m.ts >= $1 AND m.ts < $2
       UNION ALL
       SELECT t.skill_name, 0, 1 FROM tool_call t JOIN message m ON m.id = t.message_id
         JOIN session sc ON sc.session_id = m.session_id AND ${sc.sql}
        WHERE t.skill_name IS NOT NULL AND m.ts >= $1 AND m.ts < $2
     ) x GROUP BY skill ORDER BY sum(slash) + sum(tool) DESC, skill`,
    params
  )
  const invocations: SkillInvocation[] = inv.rows.map((r) => ({
    skill: r.skill,
    slashCommands: n(r.slash),
    toolCalls: n(r.tool)
  }))

  const tc = await db.query(
    `SELECT sc.source, t.name, count(*) AS calls, count(DISTINCT m.id) AS messages
     FROM tool_call t JOIN message m ON m.id = t.message_id
          JOIN session sc ON sc.session_id = m.session_id AND ${sc.sql}
     WHERE m.ts >= $1 AND m.ts < $2
     GROUP BY sc.source, t.name ORDER BY count(*) DESC, sc.source, t.name LIMIT 100`,
    params
  )
  const tools: ToolRow[] = tc.rows.map((r) => ({ source: r.source, name: r.name, calls: n(r.calls), messages: n(r.messages) }))

  const src = scope?.source
  if ((src === 'codex' || src === 'gemini' || src === 'antigravity') && invocations.length > 0) {
    // Codex、Gemini 沒有逐則訊息的 SKILL 歸屬，只能由讀取 SKILL.md／啟用工具推斷：以次數呈現，不提供 token
    const total = invocations.reduce((s, x) => s + x.toolCalls, 0)
    const readRows: SkillRow[] = invocations.map((x) => ({ skill: x.skill, messages: x.toolCalls, tokens: 0, share: total === 0 ? 0 : x.toolCalls / total }))
    return { totalMessages: total, rows: readRows, invocations, concept: 'skill', basis: 'reads', tools }
  }
  const concept: SkillStats['concept'] = src === 'codex' || src === 'antigravity' ? 'tool' : src === 'gemini' || src === 'copilot' ? 'activity' : 'skill'
  return { totalMessages, rows: skillRows, invocations, concept, basis: 'attribution', tools }
}

/** 轉成 YYYY-MM-DDTHH:00 的字串（資料庫端已轉為本機時區的整點） */
const hourLabel = (v: unknown): string => String(v)

/**
 * FR-06：每小時使用狀況。時間依傳入的時區（本機時區）計算整點。
 * series 只包含有資料的整點，畫面端自行補 0；heatmap 為「星期 × 小時」。
 */
export async function getHourlyStats(db: Db, range: TimeRange, timezone: string, scope?: QueryScope): Promise<HourlyStats> {
  const sc = scopeSql('sc', 4, scope)
  const params = [range.from, range.to, timezone, ...sc.params]
  const from = `FROM message m JOIN session sc ON sc.session_id = m.session_id AND ${sc.sql}
     LEFT JOIN usage u ON u.message_id = m.id`
  const series = await db.query(
    `SELECT to_char(date_trunc('hour', m.ts AT TIME ZONE $3), 'YYYY-MM-DD"T"HH24":00"') AS hour,
            count(*) FILTER (WHERE m.role = 'assistant') AS messages,
            count(*) FILTER (WHERE m.role = 'user' AND NOT m.sidechain) AS prompts,
            coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0) AS tokens
     ${from}
     WHERE m.ts >= $1 AND m.ts < $2
     GROUP BY 1 ORDER BY 1`,
    params
  )
  const heat = await db.query(
    `SELECT extract(dow FROM (m.ts AT TIME ZONE $3))::int AS dow,
            extract(hour FROM (m.ts AT TIME ZONE $3))::int AS hour,
            count(*) FILTER (WHERE m.role = 'assistant') AS messages,
            coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0) AS tokens
     ${from}
     WHERE m.ts >= $1 AND m.ts < $2
     GROUP BY 1, 2 ORDER BY 1, 2`,
    params
  )
  return {
    timezone,
    series: series.rows.map(
      (r): HourlyPoint => ({
        hour: hourLabel(r.hour),
        messages: n(r.messages),
        prompts: n(r.prompts),
        tokens: n(r.tokens)
      })
    ),
    heatmap: heat.rows.map((r): HeatCell => ({ dow: n(r.dow), hour: n(r.hour), messages: n(r.messages), tokens: n(r.tokens) }))
  }
}
