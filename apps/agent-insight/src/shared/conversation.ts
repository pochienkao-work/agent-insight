// 合併對話紀錄與設定頁的 IPC 型別
import type { Gate } from './types'

export interface SessionFilter {
  q?: string
  source?: string
  category?: string
  range?: string
  projectId?: number
  limit?: number
}

export interface SessionItem {
  sessionId: string
  source: string
  title: string | null
  isSubagent: boolean
  agentName: string | null
  parentSessionId: string | null
  firstTs: string | null
  lastTs: string | null
  projectId: number
  folderKey: string
  displayPath: string | null
  category: string
  categoryConfidence: number | null
  categoryMethod: 'rule' | 'manual' | null
  messages: number
  tokens: number
  hasTokens: boolean
  changedFiles: number
}

export interface ProjectRef {
  projectId: number
  source: string
  folderKey: string
  displayPath: string | null
  sessions: number
  lastTs: string | null
}

export interface ToolCallItem {
  toolUseId: string
  name: string
  filePath: string | null
  skillName: string | null
  actionKind: string | null
  input: string | null
  hasResult: number
  result: string | null
  truncated: number | null
  isError: number | null
}

export interface TimelineMessage {
  messageId: number
  role: 'user' | 'assistant'
  ts: string
  model: string | null
  skill: string | null
  command: string | null
  sidechain: boolean
  thinkingState: 'not_provided' | 'captured' | 'expired' | null
  text: string
  toolCalls: ToolCallItem[]
  thinking: { content: string | null; truncated: number }[]
}

export interface SessionLink {
  sessionId: string
  title: string | null
  agentName: string | null
}

export interface Conversation {
  keepToolResults: boolean
  keepThinking: boolean
  session: SessionItem
  messages: TimelineMessage[]
  files: { filePath: string; tools: string; changes: number; firstTs: string; lastTs: string }[]
  parent: SessionLink | null
  children: SessionLink[]
}

export interface ScanStatus {
  running: boolean
  filesDone: number
  filesTotal: number
  messagesNew: number
  lastSummary: { filesFailed: number; stats: { messagesNew: number } } | null
  lastError: string | null
}

export interface Settings {
  gate: Gate
  ingestUrl: string | null
  configPath: string
  dbPath: string
  scanIntervalMinutes: number | null
  sourceDirs: { source: string; dir: string }[]
  /** 啟用時間；null 代表未開啟 */
  keepToolResults: string | null
  keepThinking: string | null
  contentLimit: number
  retentionDays: number
  pendingUploads: number
  lastUploadAt: string | null
  lastUploadError: string | null
  pricingSyncedAt: string | null
  pricingVersion: string | null
}

export interface SourceGap {
  source: string
  code: string
  level: 'info' | 'attention'
  message: string
  howTo?: string
}

export interface UserInfo {
  hostname: string
  osUser: string
  version: string
}
