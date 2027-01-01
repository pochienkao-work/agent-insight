// 資料查詢 API（對應後端 /api/data/*）。呼叫方式沿用 AgentMonitor 的 window.api：
// 來源 Agent 為選用參數；時區使用瀏覽器時區；管理者的使用者／電腦篩選自動附加。
import { api } from './api'
import { scopeParams } from './scope-filter'
import type {
  Overview, RangeKey, SearchResult, SessionDetail, SessionOutputs, SessionSummary, SkillStats, HourlyStats, ProjectStat, TokenStats
} from '../shared/stats'

export function browserTimezone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

const common = (source?: string) => ({ source, tz: browserTimezone(), ...scopeParams() })

export interface SearchArgs {
  q: string
  limit?: number
  offset?: number
  range?: RangeKey
  source?: string
}

export interface SessionListArgs {
  limit?: number
  offset?: number
  range?: RangeKey
  projectId?: number
  source?: string
}

export const dataApi = {
  overview: (source?: string) => api<Overview>('/data/overview', { query: common(source) }),
  tokens: (range: RangeKey, source?: string) => api<TokenStats>('/data/stats/tokens', { query: { range, ...common(source) } }),
  projects: (range: RangeKey, source?: string) => api<ProjectStat[]>('/data/stats/projects', { query: { range, ...common(source) } }),
  skills: (range: RangeKey, source?: string) => api<SkillStats>('/data/stats/skills', { query: { range, ...common(source) } }),
  hourly: (range: RangeKey, source?: string) => api<HourlyStats>('/data/stats/hourly', { query: { range, ...common(source) } }),
  sessions: (p: SessionListArgs = {}) =>
    api<SessionSummary[]>('/data/sessions', {
      query: { range: p.range, limit: p.limit, offset: p.offset, projectId: p.projectId, ...common(p.source) }
    }),
  search: (p: SearchArgs) =>
    api<SearchResult>('/data/search', { query: { q: p.q, range: p.range, limit: p.limit, offset: p.offset, ...common(p.source) } }),
  sessionDetail: (id: string) => api<SessionDetail>(`/data/sessions/${encodeURIComponent(id)}`, { query: common() }),
  sessionOutputs: (id: string) => api<SessionOutputs>(`/data/sessions/${encodeURIComponent(id)}/outputs`, { query: common() })
}
