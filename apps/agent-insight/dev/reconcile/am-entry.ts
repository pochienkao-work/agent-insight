// 對帳用：以 AgentMonitor 的解析與查詢掃描紀錄快照。建置時從暫存目錄的原始碼副本匯入（不改動 apps/agent-monitor）。
import { writeFileSync } from 'node:fs'
import pg from 'pg'
import { buildSourceRoots } from './am/main/sources/index'
import { loadConfig } from './am/main/config'
import { migrate } from './am/main/db/migrate'
import { runScan } from './am/main/scan/scanner'
import { getOverview } from './am/main/queries/overview'
import { getHourlyStats, getProjectStats, getSkillStats, getTokenStats } from './am/main/queries/stats'
import { resolveRange } from './am/main/queries/time'
import { getIdentity } from './am/main/identity'

const cfg = {
  host: '127.0.0.1', port: Number(process.env.RECON_PG_PORT), database: 'recon',
  user: 'recon_app', password: 'recon-app-pw', adminUser: 'postgres', adminPassword: 'recon-admin-pw'
}
await migrate(cfg)
const pool = new pg.Pool(cfg)
const scan = loadConfig('nonexistent').config.scan
const summary = await runScan(pool, buildSourceRoots(scan), 'import', { mask: true })
const q = async (sql: string) => (await pool.query(sql)).rows
const overview = await getOverview(pool)
const all = await getTokenStats(pool, resolveRange('all'))
// 畫面統計：專案統計、SKILL 與時段（各時間區間）
const views: Record<string, unknown> = {
  overview: { topProjects: overview.topProjects, hourly: overview.hourly, skills: overview.skills, noTokenSources: overview.noTokenSources }
}
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
for (const range of ['today', '7d', '30d', 'all'] as const) {
  const r = resolveRange(range)
  const t0 = Date.now()
  views[`專案統計.${range}`] = await getProjectStats(pool, r)
  views[`SKILL.${range}`] = await getSkillStats(pool, r)
  views[`時段.${range}`] = await getHourlyStats(pool, r, tz)
  console.log(`計時 AgentMonitor 畫面查詢 ${range}：${Date.now() - t0}ms`)
}
writeFileSync(process.env.RECON_OUT!, JSON.stringify({
  identity: getIdentity(),
  failed: summary.filesFailed,
  views,
  tables: await q(`
    SELECT s.source,
      count(DISTINCT s.session_id)::int AS sessions,
      count(m.id)::int AS messages,
      count(m.id) FILTER (WHERE m.role='user' AND NOT m.sidechain)::int AS prompts,
      count(m.id) FILTER (WHERE m.sidechain)::int AS sidechain,
      coalesce(sum(u.input_tokens+u.output_tokens+u.cache_creation_tokens+u.cache_read_tokens),0)::bigint::text AS tokens,
      coalesce(sum((SELECT count(*) FROM tool_call t WHERE t.message_id=m.id)),0)::int AS tools,
      coalesce(sum((SELECT count(*) FROM tool_call t WHERE t.message_id=m.id AND t.file_path IS NOT NULL)),0)::int AS files,
      coalesce(sum((SELECT count(*) FROM tool_call t WHERE t.message_id=m.id AND t.skill_name IS NOT NULL)),0)::int AS skills,
      coalesce(sum((SELECT count(*) FROM tool_call t WHERE t.message_id=m.id AND t.action_kind IS NOT NULL)),0)::int AS actions,
      coalesce(sum((SELECT count(*) FROM message_part p WHERE p.message_id=m.id)),0)::int AS parts
    FROM session s LEFT JOIN message m ON m.session_id=s.session_id LEFT JOIN usage u ON u.message_id=m.id
    GROUP BY s.source ORDER BY s.source`),
  keys: await q(`SELECT s.source || '|' || p.folder_key || '|' || m.session_id || '|' || m.external_id AS k
    FROM message m JOIN session s USING (session_id) JOIN project p ON p.id=s.project_id ORDER BY 1`),
  toolKeys: await q('SELECT tool_use_id AS k FROM tool_call ORDER BY 1'),
  today: { tokens: overview.tokens, bySource: overview.bySource },
  allTime: all.totals,
  prices: await q(`SELECT model, input_per_mtok::float8 AS i, output_per_mtok::float8 AS o, cache_write_per_mtok::float8 AS cw, cache_read_per_mtok::float8 AS cr, currency,
    to_char(effective_from AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS f FROM model_price`)
}))
await pool.end()
