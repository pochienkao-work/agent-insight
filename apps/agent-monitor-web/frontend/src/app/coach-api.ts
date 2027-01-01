// Agent Coaching 使用者端 API（對應後端 /api/coach/*）。個人層級資料：本人或管理員。
import { api } from './api'
import type {
  AiAnalysisResult, CoachDashboard, CoachEvidenceList, CoachEvidenceSource, CoachPlan, CoachRecommendations, CoachReportMeta, GroupDashboard, SkillDraft, SkillEffectiveness,
  SkillRoadmap
} from '../shared/web'

export interface EvidenceFilter {
  behavior?: string
  source?: string
  detector?: string
  minConfidence?: number
  from?: string
  to?: string
  limit?: number
  offset?: number
}

/** subjectId 省略＝本人；管理員可指定其他使用者 */
const base = (subjectId?: number) => (subjectId === undefined ? '/coach/me' : `/coach/subjects/${subjectId}`)

export const coachApi = {
  evidence: (f: EvidenceFilter, subjectId?: number) =>
    api<CoachEvidenceList>(`${base(subjectId)}/evidence`, { query: { ...f } }),
  evidenceSource: (evidenceId: number, subjectId?: number) =>
    api<CoachEvidenceSource>(`${base(subjectId)}/evidence/${evidenceId}/source`),
  recommendations: (subjectId?: number) => api<CoachRecommendations>(`${base(subjectId)}/recommendations`),
  plan: (subjectId?: number) => api<CoachPlan>(`${base(subjectId)}/plan`),
  /** 以下兩個只有本人可呼叫（管理員不能代為標記） */
  setPlanStatus: (area: string, status: 'todo' | 'doing' | 'done') => api<CoachPlan>(`/coach/me/plan/items/${area}`, { method: 'PUT', body: { status } }),
  setFeedback: (area: string, rating: 'adopted' | 'useless' | 'inaccurate', note: string) =>
    api<{ ok: boolean }>(`/coach/me/feedback/${area}`, { method: 'PUT', body: { rating, note } }),
  skillRoadmap: (subjectId?: number) => api<SkillRoadmap>(`${base(subjectId)}/skills/roadmap`),
  skillEffectiveness: () => api<SkillEffectiveness>('/coach/me/skills/effectiveness'),
  /** 以下只有本人可呼叫（草稿屬於個人；管理員不可代為核准） */
  createSkillDraft: (skillKey: string) => api<SkillDraft>(`/coach/me/skills/${skillKey}/draft`, { method: 'POST' }),
  skillDraft: (id: number) => api<SkillDraft>(`/coach/me/skill-drafts/${id}`),
  editSkillDraft: (id: number, content: string) => api<SkillDraft>(`/coach/me/skill-drafts/${id}`, { method: 'PUT', body: { content } }),
  approveSkillDraft: (id: number) => api<SkillDraft>(`/coach/me/skill-drafts/${id}/approve`, { method: 'POST' }),
  rejectSkillDraft: (id: number) => api<SkillDraft>(`/coach/me/skill-drafts/${id}/reject`, { method: 'POST' }),
  skillDraftDownloadUrl: (id: number) => `/api/coach/me/skill-drafts/${id}/download`,
  env: () => api<{ simulated: boolean }>('/coach/env'),
  dashboard: (subjectId?: number) => api<CoachDashboard>(`${base(subjectId)}/dashboard`),
  aiAnalysis: (subjectId?: number) => api<AiAnalysisResult>(`${base(subjectId)}/ai-analysis`),
  groupDashboard: (scope: 'team' | 'organization', teamId?: number) => api<GroupDashboard>('/admin/coach/dashboard', { query: { scope, teamId } }),
  myReports: () => api<{ reports: CoachReportMeta[] }>('/coach/me/reports'),
  createMyReport: () => api<CoachReportMeta>('/coach/me/reports', { method: 'POST' }),
  allReports: () => api<{ reports: CoachReportMeta[] }>('/admin/coach/reports'),
  createReport: (body: { type: 'individual' | 'team' | 'organization'; userId?: number; teamId?: number }) =>
    api<CoachReportMeta>('/admin/coach/reports', { method: 'POST', body }),
  reportExportUrl: (id: number, format: 'json' | 'md' | 'html') => `/api/coach/reports/${id}/export?format=${format}`
}
