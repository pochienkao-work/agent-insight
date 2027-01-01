import type { HourlyStats, Overview, ProjectStat, SearchResult, SessionDetail, SessionOutputs, SessionSummary, SkillStats, SourceStat, TokenStats } from '../src/shared/stats'

export const counts = (total = 0, cost = 0) => ({
  input: total, output: 0, cacheCreation: 0, cacheRead: 0, total, costUsd: cost, unpricedMessages: 0,
  costAvailable: total > 0, costIncomplete: false
})

export const sourceStat = (source = 'claude-code', total = 4500): SourceStat => ({
  source, messages: 2, prompts: 2, sessions: 1, ...counts(total, 0.0315), hasTokens: true
})

export const project = (over: Partial<ProjectStat> = {}): ProjectStat => ({
  projectId: 1, source: 'claude-code', folderKey: 'alice-proj', displayPath: '/work/alice', messages: 2, sessions: 1,
  lastTs: '2026-10-21T05:00:00Z', ...counts(4500, 0.0315), ...over
})

export const session = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId: 'S1', source: 'claude-code', hasTokens: true, title: 'Alice 的工作階段', projectId: 1, folderKey: 'alice-proj',
  displayPath: '/work/alice', firstTs: '2026-10-21T04:00:00Z', lastTs: '2026-10-21T05:00:00Z', messages: 4, tokens: 4500,
  changedFiles: 1, hostname: 'HOST-A', osUser: 'alice', ...over
})

export const skills = (): SkillStats => ({
  totalMessages: 2,
  rows: [{ skill: 'brainstorm', messages: 1, tokens: 1500, share: 0.5 }, { skill: null, messages: 1, tokens: 3000, share: 0.5 }],
  invocations: [{ skill: 'brainstorm', slashCommands: 1, toolCalls: 1 }],
  concept: 'skill', basis: 'attribution', tools: [{ source: 'claude-code', name: 'Edit', calls: 1, messages: 1 }]
})

export const hourly = (): HourlyStats => ({
  timezone: 'Asia/Taipei', series: [{ hour: '2026-10-21T13:00', messages: 2, prompts: 2, tokens: 4500 }],
  heatmap: [{ dow: 3, hour: 13, messages: 2, tokens: 4500 }]
})

export const overview = (empty = false): Overview => ({
  generatedAt: '2026-10-21T05:30:00Z', timezone: 'Asia/Taipei',
  tokens: { ...counts(empty ? 0 : 4500, 0.0315), messages: empty ? 0 : 2 },
  bySource: empty ? [] : [sourceStat()], noTokenSources: [], topProjects: empty ? [] : [project()],
  skills: skills(), hourly: hourly().series, recentSessions: empty ? [] : [session()]
})

export const tokenStats = (): TokenStats => ({
  range: { from: '2026-10-15T00:00:00+08:00', to: '2026-10-21T13:30:00+08:00' },
  totals: { ...counts(4500, 0.0315), messages: 2 },
  byModel: [{ model: 'test-model', messages: 2, ...counts(4500, 0.0315) }], bySource: [sourceStat()], noTokenSources: []
})

export const searchResult = (): SearchResult => ({
  total: 1,
  hits: [{
    messageId: 7, source: 'claude-code', role: 'user', ts: '2026-10-21T04:00:00Z', sessionId: 'S1', sessionTitle: 'Alice 的工作階段',
    projectId: 1, folderKey: 'alice-proj', displayPath: '/work/alice', snippet: 'alice 想問 alpha 專案的進度', hostname: 'HOST-A', osUser: 'alice'
  }]
})

export const detail = (): SessionDetail => ({
  session: session(),
  messages: [{ messageId: 7, role: 'user', ts: '2026-10-21T04:00:00Z', model: null, skill: null, command: null, sidechain: false, text: 'alice 想問 alpha 專案的進度' }]
})

export const outputs = (): SessionOutputs => ({
  session: session(),
  files: [{ filePath: '/work/alice/a.py', tools: ['Edit'], changes: 1, firstTs: '2026-10-21T04:10:00Z', lastTs: '2026-10-21T04:10:00Z' }]
})
