// 主程序與畫面程序共用的型別（IPC 契約）
import type { ScanStatus, ScanSummary } from './scan'
import type { ConnectionInput, ConnectionTestResult, ConnectionView, ModelPrice, PriceInput, SettingsView, SourceGap, TransferStatus, UserInfo } from './settings'
import type { AgentFilter } from './sources'
import type {
  HourlyStats,
  ListSessionsParams,
  Overview,
  ProjectStat,
  RangeKey,
  SearchParams,
  SearchResult,
  SessionDetail,
  SessionOutputs,
  SessionSummary,
  SkillStats,
  TokenStats
} from './stats'

export interface AppStatus {
  version: string
  configSource: 'file' | 'default'
  configPath: string
  warnings: string[]
}

export interface DbState {
  status: 'idle' | 'connecting' | 'ready' | 'unavailable'
  /** 目前第幾次嘗試（從 1 起算）與總嘗試次數（首次加上重試） */
  attempt: number
  maxAttempts: number
  message?: string
  /** 資料庫版本與本程式的關係；ok＝一致、older＝資料庫較舊（需管理者升級，不可使用）、newer＝資料庫較新（只能讀取） */
  schema?: 'ok' | 'older' | 'newer'
  /** 資料庫版本較新時只能讀取，不會寫入新資料 */
  readOnly?: boolean
  /** 目前是否連到共用資料庫（連線主機不是 localhost／127.0.0.1／::1） */
  shared?: boolean
}

/** 呼叫失敗時 IPC 回傳的錯誤形式（畫面依 code 顯示對應訊息） */
export interface IpcError {
  code: 'DB_NOT_READY' | 'VALIDATION' | 'BUSY' | 'INTERNAL'
  message: string
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError }

export interface AgentMonitorApi {
  getStatus(): Promise<AppStatus>
  getDbState(): Promise<DbState>
  retryDatabase(): Promise<DbState>
  onDbState(cb: (state: DbState) => void): () => void

  // 統計與查詢（FR-04 至 FR-09）
  // source：來源 Agent 篩選，省略或 'all' 代表全部；所有查詢都只含本人本機的資料
  getOverview(source?: AgentFilter): Promise<IpcResult<Overview>>
  getTokenStats(range: RangeKey, source?: AgentFilter): Promise<IpcResult<TokenStats>>
  getProjectStats(range: RangeKey, source?: AgentFilter): Promise<IpcResult<ProjectStat[]>>
  getSkillStats(range: RangeKey, source?: AgentFilter): Promise<IpcResult<SkillStats>>
  getHourlyStats(range: RangeKey, source?: AgentFilter): Promise<IpcResult<HourlyStats>>
  searchMessages(params: SearchParams): Promise<IpcResult<SearchResult>>
  listSessions(params: ListSessionsParams): Promise<IpcResult<SessionSummary[]>>
  getSessionDetail(sessionId: string): Promise<IpcResult<SessionDetail | null>>
  getSessionOutputs(sessionId: string): Promise<IpcResult<SessionOutputs | null>>

  // 設定（FR-11、FR-12）
  getSettings(): Promise<IpcResult<SettingsView>>
  setScanInterval(minutes: number): Promise<IpcResult<number>>
  savePrice(input: PriceInput): Promise<IpcResult<ModelPrice>>
  getScanStatus(): Promise<IpcResult<ScanStatus>>
  /** sources：只匯入指定的來源 Agent；省略代表全部 */
  startImport(sources?: string[]): Promise<IpcResult<null>>
  onScanProgress(cb: (status: ScanStatus) => void): () => void
  onScanFinished(cb: (r: { summary?: ScanSummary; error?: string }) => void): () => void

  // 資料庫連線（FR-12）：這些呼叫不需要資料庫就緒
  getConnection(): Promise<IpcResult<ConnectionView>>
  testConnection(input: ConnectionInput): Promise<IpcResult<ConnectionTestResult>>
  saveConnection(input: ConnectionInput): Promise<IpcResult<ConnectionView>>

  // 管理者密碼：開啟「設定」前驗證；變更需提供目前密碼。驗證不需要資料庫就緒（未就緒時只接受預設密碼）
  verifyAdminPassword(password: string): Promise<IpcResult<boolean>>
  changeAdminPassword(current: string, next: string): Promise<IpcResult<null>>

  // 使用者／基本資料（FR-09）
  getUserInfo(): Promise<IpcResult<UserInfo>>

  // 資料來源缺口（Codex／Gemini 資料比 Claude 少的原因與可做的事）；不需要資料庫就緒
  getSourceGaps(): Promise<IpcResult<SourceGap[]>>

  // 歷史遷移（FR-15）：本機資料庫 → 共用資料庫
  getTransferStatus(): Promise<IpcResult<TransferStatus>>
  startTransfer(): Promise<IpcResult<null>>
  onTransferProgress(cb: (status: TransferStatus) => void): () => void
}

export const IPC = {
  getStatus: 'app:getStatus',
  getDbState: 'db:getState',
  retryDatabase: 'db:retry',
  dbStateChanged: 'db:stateChanged',

  getOverview: 'stats:overview',
  getTokenStats: 'stats:tokens',
  getProjectStats: 'stats:projects',
  getSkillStats: 'stats:skills',
  getHourlyStats: 'stats:hourly',
  searchMessages: 'query:search',
  listSessions: 'query:sessions',
  getSessionDetail: 'query:sessionDetail',
  getSessionOutputs: 'query:sessionOutputs',

  getSettings: 'settings:get',
  setScanInterval: 'settings:setInterval',
  savePrice: 'settings:savePrice',
  getScanStatus: 'scan:status',
  startImport: 'scan:startImport',
  scanProgress: 'scan:progress',
  scanFinished: 'scan:finished',

  getConnection: 'settings:getConnection',
  testConnection: 'settings:testConnection',
  saveConnection: 'settings:saveConnection',
  verifyAdminPassword: 'admin:verifyPassword',
  changeAdminPassword: 'admin:changePassword',
  getUserInfo: 'app:getUserInfo',
  getSourceGaps: 'app:getSourceGaps',
  getTransferStatus: 'transfer:status',
  startTransfer: 'transfer:start',
  transferProgress: 'transfer:progress'
} as const
