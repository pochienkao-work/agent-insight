// 管理者專用 API（對應後端 /api/admin/*）。
import { api } from './api'
import { browserTimezone } from './data'
import { scopeParams } from './scope-filter'
import type { RangeKey } from '../shared/stats'
import type {
  PricingOverview, KpiReport, SnapshotInfo, AdminSummary, AdminUser, CoachAccessEntry, CoachMember, CoachRun, CoachSchedule, CoachTeam, CoachUnmapped,
  AiAnalysisAdminView, AiAnalysisFailures, AiAnalysisRun, ReviewSampleItem, ReviewSummary, CoachEvidenceSummary, CoachLLM, CoachLLMCall, CoachRuleSetDetail, CoachRuleSetSummary, DetectionMode, FeasibilityOverview, KnownMachine
} from '../shared/web'

export const adminApi = {
  users: () => api<AdminUser[]>('/admin/users'),
  createUser: (body: { account: string; displayName: string; password: string }) =>
    api<AdminUser>('/admin/users', { method: 'POST', body }),
  updateUser: (id: number, body: { displayName?: string; isActive?: boolean }) =>
    api<AdminUser>(`/admin/users/${id}`, { method: 'PATCH', body }),
  deleteUser: (id: number) => api<void>(`/admin/users/${id}`, { method: 'DELETE' }),
  resetPassword: (id: number, newPassword: string) =>
    api<{ ok: boolean }>(`/admin/users/${id}/password`, { method: 'POST', body: { newPassword } }),
  addMachine: (userId: number, hostname: string, osUser: string) =>
    api<AdminUser>(`/admin/users/${userId}/machines`, { method: 'POST', body: { hostname, osUser } }),
  updateMachine: (machineId: number, hostname: string, osUser: string) =>
    api<AdminUser>(`/admin/machines/${machineId}`, { method: 'PUT', body: { hostname, osUser } }),
  deleteMachine: (machineId: number) => api<void>(`/admin/machines/${machineId}`, { method: 'DELETE' }),
  knownMachines: () => api<KnownMachine[]>('/admin/known-machines'),
  summary: (range: RangeKey, source?: string) =>
    api<AdminSummary>('/admin/stats/summary', { query: { range, source, tz: browserTimezone(), ...scopeParams() } })
}

/** 模型單價與保存期限（對應後端 /api/admin/pricing） */
export const pricingApi = {
  overview: () => api<PricingOverview>('/admin/pricing'),
  addPrice: (body: { model: string; inputPerMtok: number; outputPerMtok: number; cacheWritePerMtok: number; cacheReadPerMtok: number }) =>
    api<{ created: boolean }>('/admin/pricing/prices', { method: 'POST', body }),
  setAlias: (model: string, pricedAs: string | null) => api<{ created: boolean }>('/admin/pricing/aliases', { method: 'POST', body: { model, pricedAs } }),
  setRetention: (detailDays: number) => api<{ detailDays: number }>('/admin/pricing/retention', { method: 'PUT', body: { detailDays } })
}

/** Agent Coaching 管理者 API（對應後端 /api/admin/coach/*） */
export const coachAdminApi = {
  teams: () => api<CoachTeam[]>('/admin/coach/teams'),
  createTeam: (body: { name: string; description: string }) => api<CoachTeam>('/admin/coach/teams', { method: 'POST', body }),
  updateTeam: (id: number, body: { name?: string; description?: string; isActive?: boolean }) =>
    api<CoachTeam>(`/admin/coach/teams/${id}`, { method: 'PATCH', body }),
  members: (teamId: number) => api<{ team: CoachTeam; members: CoachMember[] }>(`/admin/coach/teams/${teamId}/members`),
  addMember: (teamId: number, userId: number, validFrom?: string) =>
    api<{ members: CoachMember[] }>(`/admin/coach/teams/${teamId}/members`, { method: 'POST', body: { userId, validFrom: validFrom || undefined } }),
  endMember: (teamId: number, memberId: number, validTo?: string) =>
    api<{ members: CoachMember[] }>(`/admin/coach/teams/${teamId}/members/${memberId}/end`, { method: 'POST', body: { validTo: validTo || undefined } }),
  unmapped: () => api<CoachUnmapped[]>('/admin/coach/unmapped'),
  accessLog: (limit = 50) => api<CoachAccessEntry[]>('/admin/coach/access-log', { query: { limit } }),
  runs: (limit = 30) => api<CoachRun[]>('/admin/coach/runs', { query: { limit } }),
  triggerRun: (period?: { periodFrom: string; periodTo: string }) => api<CoachRun>('/admin/coach/runs', { method: 'POST', body: period ?? {} }),
  snapshots: () => api<SnapshotInfo[]>('/admin/coach/snapshots'),
  createSnapshot: (month: string) => api<{ month: string; users: number; created: number; skippedExisting: number }>('/admin/coach/snapshots', { method: 'POST', body: { month } }),
  kpi: () => api<KpiReport>('/admin/coach/kpi'),
  rerun: (id: number) => api<CoachRun>(`/admin/coach/runs/${id}/rerun`, { method: 'POST' }),
  schedule: () => api<CoachSchedule>('/admin/coach/schedule'),
  setSchedule: (enabled: boolean, hour: number) => api<CoachSchedule>('/admin/coach/schedule', { method: 'PUT', body: { enabled, hour } }),
  feasibility: () => api<FeasibilityOverview>('/admin/coach/feasibility'),
  dataVolume: () => api<Record<string, { rows: number; bytes: number }>>('/admin/coach/data-volume'),
  ruleSets: () => api<CoachRuleSetSummary[]>('/admin/coach/rule-sets'),
  ruleSet: (id: number) => api<CoachRuleSetDetail>(`/admin/coach/rule-sets/${id}`),
  createRuleSet: (body: { baseId?: number; name: string; modes: Record<string, DetectionMode>; params: Record<string, number> }) =>
    api<CoachRuleSetDetail>('/admin/coach/rule-sets', { method: 'POST', body }),
  activateRuleSet: (id: number) => api<CoachRuleSetDetail>(`/admin/coach/rule-sets/${id}/activate`, { method: 'POST' }),
  llm: () => api<CoachLLM>('/admin/coach/llm'),
  saveLLM: (body: { enabled: boolean; allowCloud: boolean; purposes: CoachLLM['purposes']; tiers: CoachLLM['tiers'] }) =>
    api<CoachLLM>('/admin/coach/llm', { method: 'PUT', body }),
  llmCalls: (limit = 30) => api<CoachLLMCall[]>('/admin/coach/llm/calls', { query: { limit } }),
  evidenceSummary: () => api<CoachEvidenceSummary>('/admin/coach/evidence-summary'),
  reviewSample: (q: { behavior?: string; detector?: string; n?: number; seed?: number }) =>
    api<{ run: CoachRun | null; items: ReviewSampleItem[]; remaining: number }>('/admin/coach/review/sample', { query: q }),
  submitReview: (evidenceId: number, verdict: 'correct' | 'incorrect' | 'unclear', note: string) =>
    api<{ ok: boolean }>('/admin/coach/review', { method: 'POST', body: { evidenceId, verdict, note } }),
  reviewSummary: () => api<ReviewSummary>('/admin/coach/review/summary'),
  /** 協作總覽 AI 分析（設定、手動觸發、執行紀錄） */
  aiAnalysis: () => api<AiAnalysisAdminView>('/admin/coach/ai-analysis'),
  saveAiAnalysis: (body: { tier: 'local' | 'cloud'; withBatch: boolean; independent: { enabled: boolean; hour: number } }) =>
    api<AiAnalysisAdminView>('/admin/coach/ai-analysis', { method: 'PUT', body }),
  aiAnalysisFailures: (runId: number) => api<AiAnalysisFailures>(`/admin/coach/ai-analysis/runs/${runId}/failures`),
  runAiAnalysis: (body: { mode: 'all' } | { mode: 'selected'; userIds: number[] } | { mode: 'selected'; teamId: number }) =>
    api<AiAnalysisRun>('/admin/coach/ai-analysis/runs', { method: 'POST', body })
}

/** 與後端相同的前端驗證（後端仍會再驗證一次） */
export const ACCOUNT_RE = /^[A-Za-z0-9._@-]{1,64}$/
export const MIN_PASSWORD = 4
export const MAX_PASSWORD = 128

export function validateAccount(v: string): string {
  return ACCOUNT_RE.test(v.trim()) ? '' : '帳號只能使用英文、數字與 . _ @ -，長度 1 到 64'
}
export function validatePassword(v: string): string {
  return v.length >= MIN_PASSWORD && v.length <= MAX_PASSWORD ? '' : `密碼長度必須在 ${MIN_PASSWORD} 到 ${MAX_PASSWORD} 個字元之間`
}
export function validateName(v: string, label: string): string {
  const t = v.trim()
  // eslint-disable-next-line no-control-regex
  return t && t.length <= 255 && !/[\x00-\x1f\x7f]/.test(t) ? '' : `${label}不可為空、不可含控制字元，長度上限 255`
}
