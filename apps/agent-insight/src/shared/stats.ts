// 統計與查詢的資料型別（主程序與畫面共用）。數量一律為 number（JSON 可傳遞）。

export type RangeKey = 'today' | '7d' | '30d' | 'all'

export interface TokenCounts {
  input: number
  output: number
  cacheCreation: number
  cacheRead: number
  /** 四項加總 */
  total: number
}

export interface CostInfo {
  /** 依「訊息發生當時的單價版本」推算的美元金額，僅含有單價的模型；為估算值 */
  costUsd: number
  /** 因模型沒有設定單價而無法計價的訊息數 */
  unpricedMessages: number
  /** 至少有一則訊息可以計價。false 時 costUsd 沒有意義，畫面應顯示「—」而不是 $0 */
  costAvailable: boolean
  /** 有訊息缺單價、缺 token，或只能以模型單價對應估算，costUsd 只含以模型本身單價計價的部分；畫面應註明「不完整」 */
  costIncomplete: boolean
  /** 沒有公開單價、由管理者對應到其他模型單價推算的金額（估算）；不併入 costUsd */
  estimatedCostUsd?: number
  /** 以對應單價估算的訊息數 */
  estimatedMessages?: number
}

/**
 * 沒有 token 紀錄的來源（Gemini／Antigravity、Copilot）的**估算**用量，依已保存的對話文字長度推算。
 * 這是估算值，**不併入任何實測的 token 合計與費用**，畫面必須標示「估算」。
 * 它是下限：只含已保存的提問與回應文字，不含系統提示、工具輸出與重送的上下文。
 */
export interface UsageEstimate {
  /** 估算方法與版本；公式變更時遞增，方便回溯 */
  method: 'chars_v1'
  /** 提問文字推算的 token（輸入側下限） */
  inputTokens: number
  /** 回應文字推算的 token（輸出側下限） */
  outputTokens: number
  /** 兩者加總 */
  total: number
  /** 納入估算的回應數（沒有 token 紀錄的 AI 回應） */
  messages: number
}

/** 單一來源 Agent 的用量（「全部」模式下用於依 Agent 拆分） */
export interface SourceStat extends TokenCounts, CostInfo {
  source: string
  /** AI 回應數（模型呼叫次數） */
  messages: number
  prompts: number
  sessions: number
  /** 此來源在範圍內是否有任何 token 用量紀錄；false 代表只有次數與時間（例如 Gemini、Copilot） */
  hasTokens: boolean
  /** 只在 hasTokens 為 false 且有已保存文字時才有；估算值，與上面的實測欄位完全分開 */
  estimate?: UsageEstimate
}

export interface ModelStat extends TokenCounts, CostInfo {
  model: string
  messages: number
}

export interface ProjectStat extends TokenCounts, CostInfo {
  projectId: number
  source: string
  folderKey: string
  displayPath: string | null
  messages: number
  sessions: number
  lastTs: string | null
}

export interface TokenStats {
  range: { from: string; to: string }
  totals: TokenCounts & CostInfo & { messages: number }
  byModel: ModelStat[]
  /** 依來源 Agent 拆分（只含範圍內有資料的來源） */
  bySource: SourceStat[]
  /** 有活動但完全沒有 token 紀錄的來源；合併費用因此不完整 */
  noTokenSources: string[]
}

export interface SkillRow {
  /** null 代表沒有 SKILL 歸屬 */
  skill: string | null
  messages: number
  tokens: number
  /** 占全部 assistant 訊息的比例，所有列加總為 1 */
  share: number
}

export interface SkillInvocation {
  skill: string
  /** 以斜線指令觸發的次數 */
  slashCommands: number
  /** 以 Skill 工具呼叫的次數 */
  toolCalls: number
}

/** 工具呼叫統計（Codex 等沒有 SKILL 概念的來源，以工具呼叫取代） */
export interface ToolRow {
  source: string
  name: string
  calls: number
  /** 使用過該工具的 AI 回應數 */
  messages: number
}

export interface SkillStats {
  /** attribution：Claude 的回應數；reads：Codex／Gemini 的 SKILL 被讀取或啟用次數 */
  totalMessages: number
  rows: SkillRow[]
  invocations: SkillInvocation[]
  /** 目前篩選的 Agent 對應的主要概念：skill（Claude 與「全部」）、tool（Codex）、activity（Gemini、Copilot：只有次數與時段） */
  concept: 'skill' | 'tool' | 'activity'
  /** rows 的口徑：attribution＝依回應歸屬（含 token）；reads＝依 SKILL 被讀取／啟用次數（無 token，為推估） */
  basis: 'attribution' | 'reads'
  tools: ToolRow[]
}

export interface HourlyPoint {
  /** 本機時區的整點，格式 YYYY-MM-DDTHH:00 */
  hour: string
  messages: number
  prompts: number
  tokens: number
}

export interface HeatCell {
  /** 0 = 星期日 … 6 = 星期六 */
  dow: number
  /** 0–23 */
  hour: number
  messages: number
  tokens: number
}

export interface HourlyStats {
  timezone: string
  series: HourlyPoint[]
  heatmap: HeatCell[]
}

export interface SessionSummary {
  sessionId: string
  source: string
  /** 此 session 是否有 token 用量紀錄（false 時 tokens 為 0 但意義是「無資料」） */
  hasTokens: boolean
  title: string | null
  projectId: number
  folderKey: string
  displayPath: string | null
  firstTs: string | null
  lastTs: string | null
  messages: number
  tokens: number
  changedFiles: number
  /** 子 Agent 對話：由主對話派工產生 */
  isSubagent?: boolean
  agentName?: string | null
  parentSessionId?: string | null
}

export interface SearchParams {
  q: string
  /** 來源 Agent；省略或 all 代表全部 */
  source?: string
  limit?: number
  offset?: number
  range?: RangeKey
}

export interface SearchHit {
  messageId: number
  source: string
  role: 'user' | 'assistant'
  ts: string
  sessionId: string
  sessionTitle: string | null
  projectId: number
  folderKey: string
  displayPath: string | null
  /** 命中位置附近的片段 */
  snippet: string
}

export interface SearchResult {
  total: number
  hits: SearchHit[]
}

export interface SessionMessage {
  messageId: number
  role: 'user' | 'assistant'
  ts: string
  model: string | null
  skill: string | null
  command: string | null
  sidechain: boolean
  text: string
  /** 這則回應的工具呼叫（依時間軸顯示） */
  toolCalls?: SessionToolCall[]
}

export interface SessionToolCall {
  name: string
  filePath: string | null
  skillName: string | null
  actionKind: string | null
  /** 遮罩並限長後的指令／參數；來源沒有提供、未記錄（啟用前）、瀏覽器工具或已超過保存期限時為 null。不含執行結果 */
  input: string | null
}

export interface SessionLink {
  sessionId: string
  title: string | null
  agentName: string | null
}

export interface SessionDetail {
  session: SessionSummary
  messages: SessionMessage[]
  /** 子 Agent 對話的主對話；主對話不在資料庫時為 null */
  parent?: SessionLink | null
  /** 由此對話派工產生的子 Agent 對話 */
  children?: SessionLink[]
}

export interface ChangedFile {
  filePath: string
  /** 被哪些工具變更過（例如 Edit、Write） */
  tools: string[]
  changes: number
  firstTs: string
  lastTs: string
}

export interface SessionOutputs {
  session: SessionSummary
  /** 由 Edit / Write 等工具呼叫「推算」出的檔案變更；無法涵蓋 Bash 等工具產生的檔案 */
  files: ChangedFile[]
}

export interface ListSessionsParams {
  /** 來源 Agent；省略或 all 代表全部 */
  source?: string
  limit?: number
  offset?: number
  projectId?: number
  range?: RangeKey
}

export interface Overview {
  generatedAt: string
  timezone: string
  tokens: TokenStats['totals']
  bySource: SourceStat[]
  noTokenSources: string[]
  topProjects: ProjectStat[]
  skills: SkillStats
  hourly: HourlyPoint[]
  recentSessions: SessionSummary[]
}
