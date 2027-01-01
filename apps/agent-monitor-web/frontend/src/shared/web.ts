// Web 端新增的資料型別（登入、管理）。查詢用型別沿用 ./stats（與 AgentMonitor 一致）。
import type { HourlyStats, ModelStat, ProjectStat, SkillStats, SourceStat, TokenStats } from './stats'

export type Role = 'admin' | 'user'

export interface MachineRef {
  hostname: string
  osUser: string
}

export interface AuthUser {
  id: number
  account: string
  displayName: string
  role: Role
  machines: MachineRef[]
  /** 內建 admin 仍使用 AgentMonitor 預設密碼時為 true，畫面應提示盡快變更 */
  defaultPassword: boolean
}

export interface AdminMachine {
  id: number
  hostname: string
  osUser: string
}

export interface AdminUser {
  id: number
  account: string
  displayName: string
  role: Role
  isActive: boolean
  createdAt: string
  machines: AdminMachine[]
}

export interface KnownMachine {
  hostname: string
  osUser: string
  sessions: number
  lastSeen: string | null
  /** 目前已對應給哪個 Web 帳號；null 代表尚未對應 */
  owner: string | null
}

/** 全體統計中依使用者／電腦拆分的一列 */
export interface UsageRow {
  input: number
  output: number
  cacheCreation: number
  cacheRead: number
  total: number
  costUsd: number
  unpricedMessages: number
  costAvailable: boolean
  costIncomplete: boolean
  messages: number
  prompts: number
  sessions: number
  lastTs: string | null
}

export interface UserUsage extends UsageRow {
  /** null 代表尚未對應到任何 Web 使用者 */
  userId: number | null
  account: string | null
  machines: number
}

export interface MachineUsage extends UsageRow {
  hostname: string
  osUsers: number
}

export interface IdentityUsage extends UsageRow {
  hostname: string
  osUser: string
  owner: string | null
}

export interface AdminSummary {
  range: { from: string; to: string }
  timezone: string
  tokens: TokenStats['totals']
  byModel: ModelStat[]
  bySource: SourceStat[]
  noTokenSources: string[]
  byUser: UserUsage[]
  byMachine: MachineUsage[]
  identities: IdentityUsage[]
  topProjects: ProjectStat[]
  skills: SkillStats
  hourly: HourlyStats
}

// ---- Agent Coaching（step-002）：團隊、成員歷史、未對應、稽核 ----

export interface CoachTeam {
  id: number
  name: string
  description: string
  isActive: boolean
  createdAt: string
  /** 目前仍有效的成員數 */
  currentMembers: number
  /** 含已結束期間的歷史筆數 */
  totalMemberships: number
}

export interface CoachMember {
  id: number
  userId: number
  account: string
  displayName: string
  /** 對外使用的去識別化代號（報告、稽核以代號呈現） */
  subjectCode: string
  validFrom: string
  /** 不含；null 表示目前仍有效 */
  validTo: string | null
  isCurrent: boolean
}

export interface CoachUnmapped {
  hostname: string
  osUser: string
  sessions: number
  sources: string[]
  lastSeen: string | null
}

export interface CoachAccessEntry {
  id: number
  at: string
  actor: string
  action: string
  allowed: boolean
  subjectCode: string | null
  detail: Record<string, unknown>
}

// ---- Agent Coaching（step-003）：分析批次、排程、可行性矩陣 ----

export interface CoachRun {
  id: number
  trigger: 'schedule' | 'manual' | 'snapshot'
  triggeredBy: string
  periodFrom: string
  periodTo: string
  ruleSetId: number
  ruleVersion: number | null
  status: 'running' | 'succeeded' | 'failed' | 'superseded'
  error: string | null
  stats: {
    sessionsInPeriod?: number
    tasks?: number
    users?: number
    excludedNoUserText?: number
    unmappedSessions?: number
    unmappedIdentities?: number
    tasksBySource?: Record<string, number>
    supersededRuns?: number
  }
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
  rerunOf: number | null
}

export interface CoachSchedule {
  enabled: boolean
  hour: number
  timezone: string
  /** 後端是否有啟動排程執行緒（AMW_COACH_SCHEDULER） */
  schedulerRunning: boolean
}

export type Detectability = 'yes' | 'partial' | 'no'

export interface FeasibilityBehavior {
  key: string
  label: string
  /** A＝rule、B＝rule_then_llm、C＝llm */
  level: 'A' | 'B' | 'C' | 'off'
  requires: string[]
  note: string
  sources: Record<string, { static: Detectability; observable: number; total: number; coverage: number | null }>
}

/** 資料類別狀態：completeness 類用 sufficient／insufficient；capability 類只會是 observed／not_observed，絕不是 insufficient */
export type DataCategoryStatus = 'sufficient' | 'insufficient' | 'unavailable' | 'none' | 'observed' | 'not_observed'

export interface DataCategoryCell {
  category: string
  label: string
  /** completeness＝每個 session 理應都有；capability＝視使用情境才出現（低比例不代表缺漏） */
  kind: 'completeness' | 'capability'
  observableSessions: number
  totalSessions: number
  coverage: number | null
  status: DataCategoryStatus
  staticDetectability: Detectability | null
  note: string
}

export interface FeasibilityDataCategory {
  key: string
  label: string
  kind: 'completeness' | 'capability'
  note: string
  sources: Record<string, DataCategoryCell>
}

export interface FeasibilityOverview {
  run: CoachRun | null
  params: { coverage_threshold?: number; min_tasks?: number }
  sources: string[]
  tasksBySource: Record<string, number>
  usersBySource: Record<string, number>
  behaviors: FeasibilityBehavior[]
  dataCategories?: FeasibilityDataCategory[]
  legend: Record<Detectability, string>
}

// ---- Agent Coaching（step-004）：規則集、LLM、證據彙總 ----

export type DetectionMode = 'rule' | 'rule_then_llm' | 'llm' | 'off'

export interface CoachRuleSetSummary {
  id: number
  version: number
  name: string
  params: Record<string, number>
  isActive: boolean
  createdBy: string
  createdAt: string
}

export interface CoachRuleSetDetail extends CoachRuleSetSummary {
  checksum: string | null
  usedByRuns: number
  hasBehaviorRules: boolean
  behaviors: {
    key: string
    label: string
    level: string
    detectionMode: DetectionMode
    definition: string
    rules: { key: string; kind: string; confidence: number; llmConfirm: boolean; pattern?: string | null; names?: string[] | null }[]
  }[]
}

export interface LLMTier {
  base_url: string
  model: string
  api_key_env: string
  timeout_s: number
  max_tokens: number
}

export interface CoachLLM {
  enabled: boolean
  allowCloud: boolean
  purposes: Record<string, 'local' | 'cloud'>
  tiers: { local: LLMTier; cloud: LLMTier }
  sensitivePurposes: string[]
  availability: Record<string, boolean>
  last24h: { calls: number; errors: number; invalid: number; tokensIn: number; tokensOut: number }
  cachedResults: number
}

export interface CoachLLMCall {
  id: number
  runId: number | null
  purpose: string
  tier: string
  provider: string
  model: string
  promptVersion: string
  status: 'ok' | 'error' | 'invalid'
  error: string | null
  tokensIn: number | null
  tokensOut: number | null
  latencyMs: number | null
  at: string
}

export interface CoachEvidenceSummary {
  run: CoachRun | null
  behaviors: { behavior: string; detector: string; count: number; avgConfidence: number }[]
  categories: { category: string; count: number }[]
}

// ---- Agent Coaching（step-005）：Evidence Explorer ----

export interface CoachEvidenceItem {
  id: number
  behavior: string
  label: string
  source: string
  sessionId: string
  sessionTitle: string | null
  turnId: string | null
  evidenceType: 'user_text' | 'assistant_text' | 'tool_call' | 'skill' | 'message_meta' | 'session_pattern'
  observation: string
  confidence: number
  detector: 'rule' | 'rule+llm' | 'llm'
  ruleKey: string | null
  ts: string | null
  hasMessage: boolean
  hasTool: boolean
}

export interface CoachEvidenceList {
  subjectCode: string
  run: CoachRun | null
  total: number
  limit: number
  offset: number
  items: CoachEvidenceItem[]
  facets: { behavior: Record<string, number>; source: Record<string, number>; detector: Record<string, number> }
}

export interface CoachEvidenceSource {
  subjectCode: string
  evidenceId: number
  behavior: string
  observation: string
  confidence: number
  detector: string
  sessionId: string
  source: string
  message: null | {
    id: number; role: 'user' | 'assistant'; ts: string; model: string | null; skill: string | null; command: string | null
    sidechain: boolean; sessionTitle: string | null; text: string; truncated: boolean
  }
  tools: { toolUseId: string; name: string; filePath: string | null; skill: string | null; isEvidence: boolean }[]
  context: { id: number; role: string; ts: string; text: string }[]
}

// ---- Agent Coaching（step-007）：人工抽樣審閱 ----

export interface ReviewSampleItem {
  evidenceId: number
  userId: number
  subjectCode: string
  source: string
  behavior: string
  label: string
  observation: string
  confidence: number
  detector: 'rule' | 'rule+llm' | 'llm'
  ruleKey: string | null
  hasMessage: boolean
  hasTool: boolean
}

export interface ReviewGroup {
  behavior: string
  label: string
  detector: string
  reviewed: number
  correct: number
  incorrect: number
  unclear: number
  precision: number | null
  sufficient: boolean
  evidenceInLatestRun: number | null
  suggestion: string | null
  rules: { ruleKey: string | null; reviewed: number; correct: number; incorrect: number; unclear: number; precision: number | null }[]
}

export interface ReviewSummary {
  run: CoachRun | null
  minReviewed: number
  groups: ReviewGroup[]
  agreement: {
    B?: Record<string, { candidates: number; confirmed: number }>
    C?: Record<string, { sessions: number; llm: number; rule: number; both: number }>
  } | null
  limits: string
}

// ---- Agent Coaching（step-008）：改善建議、個人改善計畫、回饋 ----

export type RecArea = 'task_planning' | 'decomposition' | 'verification' | 'agent_selection' | 'skill_utilization' | 'cost_efficiency'

export interface CoachRecommendation {
  area: RecArea
  label: string
  phase: 1 | 2 | 3
  phaseLabel: string
  priority: 'high' | 'medium' | 'low'
  /** 觀察事實：由程式以數字產生 */
  observation: string
  /** 分析判斷 */
  judgement: string
  /** 建議行動（編號步驟） */
  action: string
  evidence: Record<string, unknown>[]
  confidence: number
  basis: 'fact' | 'llm'
  generatedBy: 'template' | 'llm'
  estimate: null | { currency: string; candidateTasks: number; currentCost: number; estimatedSavings: number; assumptions: string[] }
  feedback: null | { rating: 'adopted' | 'useless' | 'inaccurate'; note: string }
  planStatus: null | 'todo' | 'doing' | 'done'
}

export interface CoachRecommendations {
  subjectCode: string
  run: CoachRun | null
  disclaimer: string
  recommendations: CoachRecommendation[]
  notEvaluated: { area: string; label: string; reason: string }[]
  areas: Record<string, string>
}

export interface CoachPlanItem {
  area: string
  label: string
  phase: number
  title: string
  action: string
  priority: 'high' | 'medium' | 'low'
  status: 'todo' | 'doing' | 'done'
  active: boolean
  completedAt: string | null
}

export interface CoachPlan {
  subjectCode: string
  phases: { phase: number; label: string; items: CoachPlanItem[] }[]
  focusPhase: number | null
  progress: { done: number; total: number }
  disclaimer: string
}

// ---- Agent Coaching（step-009）：Skill Intelligence ----

export interface SkillScanFinding {
  severity: 'block' | 'warn'
  code: string
  message: string
  line: number | null
}

export interface SkillScan {
  passed: boolean
  scannerVersion: string
  findings: SkillScanFinding[]
  blocking: number
  warnings: number
}

export type SkillDraftStatus = 'draft' | 'modified' | 'approved' | 'rejected'

export interface SkillDraft {
  id: number
  skillKey: string
  name: string
  version: number
  status: SkillDraftStatus
  generatedBy: 'template' | 'llm'
  scan: SkillScan
  edited: boolean
  createdAt: string
  updatedAt: string
  reviewedAt: string | null
  content?: string
  originalContent?: string
}

export interface SkillRoadmapItem {
  rank: number
  skillKey: string
  name: string
  summary: string
  priority: 'high' | 'medium' | 'low'
  reason: string
  area: string | null
  areaLabel: string | null
  evidence: Record<string, unknown>[]
  confidence: number
  basis: 'fact' | 'llm'
  draft: null | { id: number; version: number; status: SkillDraftStatus }
}

export interface SkillRoadmap {
  subjectCode: string
  run: CoachRun | null
  disclaimer: string
  notice: string
  roadmap: SkillRoadmapItem[]
  catalog: { key: string; name: string; summary: string }[]
}

export interface SkillEffectiveness {
  items: { skillKey: string; name: string; approvedAt: string; calledNow: number; relatedBehavior: string | null; relatedRate: number | null }[]
  note: string
}

// ---- Agent Coaching（step-010）：Dashboard 與報告 ----

export interface DashboardBlock {
  key: string
  title: string
  period: { from: string; to: string } | null
  coverage: number | null
  /** 資料不足時的說明；有值代表這個區塊不能下結論 */
  insufficient: string | null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [k: string]: any
}

export interface CoachDashboard {
  subjectCode: string
  meta: { simulated: boolean; period: { from: string; to: string } | null; run: { id: number; startedAt: string } | null; ruleVersion: number | null; calibration: string; disclaimer: string }
  hasData: boolean
  note: string | null
  blocks: DashboardBlock[]
}

export interface TrendPoint {
  month: string
  ruleVersion: number
  value: number | null
  status: string
  coverage: number | null
  comparableWithPrevious: boolean | null
  delta: number | null
  coverageShift: boolean
  note: string | null
}

export interface TrendAnswer {
  key: string
  question: string
  indicator: string
  state: 'improving' | 'flat' | 'declining' | 'insufficient'
  text: string
  months: number
  from: { month: string; value: number } | null
  to: { month: string; value: number } | null
}

export interface CoachTrend {
  available: boolean
  message?: string
  months: number
  series?: Record<string, TrendPoint[]>
  labels?: Record<string, string>
  answers: TrendAnswer[]
  notes?: string[]
}

export interface SnapshotInfo {
  month: string
  ruleVersion: number
  users: number
  createdAt: string
  createdBy: string
}

export interface KpiItem {
  key: string
  label: string
  target: string | number
  actual: string | number | null
  met: boolean
  denominator: number | null
  note: string
}

export interface KpiReport {
  run: { id: number } | null
  kpis: KpiItem[]
  users?: number
  note: string
}

export interface GroupAggregate {
  members: number
  withData: number
  suppressed: boolean
  dimensions?: Record<string, { label: string; scored: number; insufficient: number; mean: number | null; median: number | null; distribution: Record<string, number | string>; meanCoverage: number | null }>
  maturity?: Record<string, number | string>
  tendencies?: Record<string, Record<string, number | string>>
  recommendationAreas?: { area: string; label: string; members: number | string }[]
  tasksBySource?: Record<string, number>
}

export interface GroupDashboard {
  meta: CoachDashboard['meta'] & { type: 'team' | 'organization' }
  team?: { id: number; name: string; asOf: string }
  teams?: { name: string; members: number; reportable: boolean }[]
  minTeamSize: number
  aggregate: GroupAggregate
  note?: string
  evolution: { available: boolean; message?: string }
}

export interface CoachReportMeta {
  id: number
  type: 'individual' | 'team' | 'organization'
  subjectCode: string | null
  teamId: number | null
  runId: number | null
  periodFrom: string | null
  periodTo: string | null
  ruleVersion: number | null
  generatedAt: string
  generatedBy: string
  simulated: boolean
  contentHash: string
}

// ---- 協作總覽 AI 分析（coach-ai-analysis-20261111）----

/** 協作總覽六張卡片的代號（與後端 COLLAB_CARDS 一致） */
export type AiCardKey = 'collaboration_score' | 'thinking' | 'working' | 'agent_collaboration' | 'improvement_coach' | 'behavior_evolution'

export interface AiAnalysisRun {
  id: number
  trigger: 'manual_all' | 'manual_selected' | 'with_batch' | 'independent'
  triggeredBy: string
  scope: { all?: boolean; userIds?: number[]; teamId?: number }
  tier: 'local' | 'cloud'
  status: 'running' | 'succeeded' | 'partial' | 'failed'
  total: number
  succeeded: number
  failed: number
  startedAt: string
  finishedAt: string | null
  error: string | null
}

export interface AiAnalysisFailures {
  run: AiAnalysisRun
  failures: { userId: number; account: string; displayName: string; reason: string; cards?: string[] }[]
}

export interface AiAnalysisAdminView {
  settings: { tier: 'local' | 'cloud'; withBatch: boolean; independent: { enabled: boolean; hour: number } }
  batchSchedule: { enabled: boolean; hour: number; timezone: string }
  warnings: string[]
  llm: { enabled: boolean; allowCloud: boolean; tier: 'local' | 'cloud'; usable: boolean; message: string | null }
  running: AiAnalysisRun | null
  runs: AiAnalysisRun[]
}

export interface AiCardResult {
  /** ok：有意見；failed：分析失敗或資料不足（reason）；running：分析中；none：尚未分析（reason） */
  state: 'ok' | 'failed' | 'running' | 'none'
  points?: string[]
  reason?: string
  createdAt?: string
  runId?: number
  reportRunId?: number | null
  ruleVersion?: number | null
}

export interface AiAnalysisResult {
  subjectCode: string
  notice: string
  calibration: string
  running: boolean
  cards: Partial<Record<AiCardKey, AiCardResult>>
}

/** 模型單價、單價對應與指令保存期限（管理者） */
export interface PricingVersion {
  id: number
  model: string
  inputPerMtok: number
  outputPerMtok: number
  cacheWritePerMtok: number
  cacheReadPerMtok: number
  effectiveFrom: string
}

export interface PricingModel {
  model: string
  current: PricingVersion | null
  history: PricingVersion[]
  hasUsage: boolean
  pricedAs: string | null
  aliasHistory: { pricedAs: string | null; effectiveFrom: string; createdBy: string | null }[]
}

export interface PricingOverview {
  writable: boolean
  reason: string | null
  models: PricingModel[]
  retention: { detailDays: number; updatedAt: string; updatedBy: string | null } | null
}
