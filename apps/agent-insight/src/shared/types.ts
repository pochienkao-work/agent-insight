// Rust 指令與畫面共用的型別（IPC 契約）
import type { HourlyStats, Overview, ProjectStat, RangeKey, SkillStats, TokenStats } from './stats'
import type { AgentFilter } from './sources'
import type { Conversation, ProjectRef, ScanStatus, SessionFilter, SessionItem, Settings, SourceGap, UserInfo } from './conversation'

export interface IpcError {
  code: 'BLOCKED' | 'VALIDATION' | 'BUSY' | 'INTERNAL'
  message: string
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError }

export type GateState = 'unconfigured' | 'token_invalid' | 'unverified' | 'ready' | 'offline'

export interface Gate {
  state: GateState
  message: string
  canCollect: boolean
}

export interface InsightApi {
  getGate(): Promise<Gate>
  retryGate(): Promise<Gate>
  onGate(cb: (g: Gate) => void): () => void
  /** 有新資料寫入本機資料庫時觸發 */
  onDataChanged(cb: () => void): () => void

  getOverview(source?: AgentFilter): Promise<IpcResult<Overview>>
  getTokenStats(range: RangeKey, source?: AgentFilter): Promise<IpcResult<TokenStats>>
  getProjectStats(range: RangeKey, source?: AgentFilter): Promise<IpcResult<ProjectStat[]>>
  getSkillStats(range: RangeKey, source?: AgentFilter): Promise<IpcResult<SkillStats>>
  getHourlyStats(range: RangeKey, source?: AgentFilter): Promise<IpcResult<HourlyStats>>

  verifyAdminPassword(password: string): Promise<IpcResult<boolean>>
  lockAdmin(): Promise<void>

  listProjects(): Promise<IpcResult<ProjectRef[]>>
  listSessions(filter: SessionFilter): Promise<IpcResult<SessionItem[]>>
  getConversation(sessionId: string): Promise<IpcResult<Conversation | null>>
  /** category 為 null 代表改回自動判定；只存本機 */
  setCategory(sessionId: string, category: string | null): Promise<IpcResult<null>>

  getSettings(): Promise<IpcResult<Settings>>
  setKeep(kind: 'toolResults' | 'thinking', enabled: boolean, acknowledged: boolean): Promise<IpcResult<null>>
  getSourceGaps(): Promise<IpcResult<SourceGap[]>>
  getUserInfo(): Promise<IpcResult<UserInfo>>
  getScanStatus(): Promise<IpcResult<ScanStatus>>
  startScan(full: boolean): Promise<IpcResult<null>>
  onScanProgress(cb: (s: ScanStatus) => void): () => void
}
