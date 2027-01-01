import type pg from 'pg'
import type { Overview } from '../../shared/stats'
import type { QueryScope } from './scope'
import { listSessions } from './sessions'
import { getHourlyStats, getProjectStats, getSkillStats, getTokenStats } from './stats'
import { localTimezone, resolveRange } from './time'

export const TOP_PROJECTS = 5
export const RECENT_SESSIONS = 5

/** 今日總覽：「今日」為本機時區 0 點至現在；只含本人本機的資料，可再限定來源 */
export async function getOverview(
  db: pg.Pool | pg.PoolClient,
  now: Date = new Date(),
  timezone: string = localTimezone(),
  scope?: QueryScope
): Promise<Overview> {
  const range = resolveRange('today', now)
  const [tokens, topProjects, skills, hourly, recentSessions] = await Promise.all([
    getTokenStats(db, range, scope),
    getProjectStats(db, range, TOP_PROJECTS, scope),
    getSkillStats(db, range, scope),
    getHourlyStats(db, range, timezone, scope),
    // 最近有活動的 session（含其推算的檔案變更數），不限於今日，空畫面時仍可看到最近的產出
    listSessions(db, { limit: RECENT_SESSIONS }, now, scope ?? {})
  ])
  return {
    generatedAt: now.toISOString(),
    timezone,
    tokens: tokens.totals,
    bySource: tokens.bySource,
    noTokenSources: tokens.noTokenSources,
    topProjects,
    skills,
    hourly: hourly.series,
    recentSessions
  }
}
