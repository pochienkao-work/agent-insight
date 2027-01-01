import type { AdminSummary, AdminUser, KnownMachine, UsageRow } from '../src/shared/web'
import { counts, hourly, project, skills, sourceStat } from './fixtures'

const usage = (total: number, cost: number, over: Partial<UsageRow> = {}): UsageRow => ({
  ...counts(total, cost), messages: 2, prompts: 2, sessions: 1, lastTs: '2026-10-21T05:00:00Z', ...over
})

export const adminUser = (over: Partial<AdminUser> = {}): AdminUser => ({
  id: 2, account: 'alice', displayName: 'Alice', role: 'user', isActive: true, createdAt: '2026-10-21T01:00:00Z',
  machines: [{ id: 11, hostname: 'HOST-A', osUser: 'alice' }], ...over
})

export const adminRow = (): AdminUser =>
  adminUser({ id: 1, account: 'admin', displayName: '系統管理者', role: 'admin', machines: [] })

export const known = (): KnownMachine[] => [
  { hostname: 'HOST-A', osUser: 'alice', sessions: 3, lastSeen: '2026-10-21T05:00:00Z', owner: 'alice' },
  { hostname: 'HOST-B', osUser: 'carol', sessions: 2, lastSeen: '2026-10-21T04:00:00Z', owner: null }
]

export const adminSummary = (): AdminSummary => ({
  range: { from: '2026-10-15T00:00:00+08:00', to: '2026-10-21T13:30:00+08:00' },
  timezone: 'Asia/Taipei',
  tokens: { ...counts(11100, 0.0765), messages: 4 },
  byModel: [{ model: 'test-model', messages: 4, ...counts(11100, 0.0765) }],
  bySource: [sourceStat('claude-code', 10500), sourceStat('codex', 600)],
  noTokenSources: [],
  byUser: [
    { userId: 2, account: 'alice', machines: 1, ...usage(4500, 0.0315) },
    { userId: null, account: null, machines: 2, ...usage(6600, 0.045) }
  ],
  byMachine: [
    { hostname: 'HOST-B', osUsers: 1, ...usage(6000, 0.042) },
    { hostname: 'HOST-A', osUsers: 2, ...usage(5100, 0.0345) }
  ],
  identities: [
    { hostname: 'HOST-A', osUser: 'alice', owner: 'alice', ...usage(4500, 0.0315) },
    { hostname: 'HOST-B', osUser: 'carol', owner: null, ...usage(6000, 0.042) }
  ],
  topProjects: [project()],
  skills: skills(),
  hourly: hourly()
})
