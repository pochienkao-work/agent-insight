export interface ModelPrice {
  id: number
  model: string
  /** 每百萬 token 的美元單價 */
  inputPerMtok: number
  outputPerMtok: number
  cacheWritePerMtok: number
  cacheReadPerMtok: number
  effectiveFrom: string
  createdAt: string
}

export interface PriceInput {
  model: string
  inputPerMtok: number
  outputPerMtok: number
  cacheWritePerMtok: number
  cacheReadPerMtok: number
}

export interface ModelPriceSummary {
  model: string
  /** 目前生效（最新）的單價；null 代表尚未設定 */
  current: ModelPrice | null
  /** 歷史版本，由新到舊（含目前這一筆） */
  history: ModelPrice[]
  /** 資料庫中是否已有此模型的用量資料 */
  hasUsage: boolean
  /** 管理者設定的單價對應：沒有本身單價時以此模型的單價估算 */
  pricedAs?: string | null
}

export interface SettingsView {
  scanIntervalMinutes: number
  /** 目前生效的間隔來自使用者設定，或設定檔／預設值 */
  intervalSource: 'user' | 'config'
  minIntervalMinutes: number
  maxIntervalMinutes: number
  configPath: string
  configSource: 'file' | 'default'
  projectsDir: string
  /** 各來源 Agent 讀取紀錄的位置 */
  sourceDirs?: { source: string; dir: string }[]
  prices: ModelPriceSummary[]
  /** 連到共用資料庫時，單價由 AgentMonitorWeb 管理者統一維護，這裡只能檢視 */
  pricesReadOnly?: boolean
}

/** 資料庫連線設定（FR-12）。密碼只能寫入，不會回傳給畫面 */
export interface ConnectionView {
  host: string
  port: number
  database: string
  user: string
  /** 是否已設定密碼（不回傳密碼本身） */
  hasPassword: boolean
  /** 實際生效的 migration 模式：auto＝本程式套用；never＝由管理者升級 */
  migrate: 'auto' | 'never'
  /** 設定檔是否明確指定了 migrate；false 代表依本機／共用庫自動決定 */
  migrateExplicit: boolean
  /** local＝本機資料庫（localhost／127.0.0.1／::1）；shared＝共用資料庫 */
  mode: 'local' | 'shared'
  /** 共用資料庫模式下，寫入前會遮罩敏感資料 */
  maskingActive: boolean
  configPath: string
  /** 從本機切換到共用庫時記下的本機連線摘要（可用於歷史遷移）；沒有則為 null */
  previousLocal: { host: string; port: number; database: string } | null
}

export interface ConnectionInput {
  host: string
  port: number
  database: string
  user: string
  /** 省略或空字串代表沿用目前的密碼 */
  password?: string
  /** 省略代表依本機／共用庫自動決定 */
  migrate?: 'auto' | 'never'
}

export interface ConnectionTestResult {
  ok: boolean
  message: string
  mode: 'local' | 'shared'
  /** 資料庫版本與本程式的關係；無法判斷時省略 */
  schema?: 'ok' | 'older' | 'newer' | 'empty'
}

/** 「使用者／基本資料」：本機電腦名稱、使用者帳號、AgentMonitor 版本（FR-09） */
export interface UserInfo {
  hostname: string
  osUser: string
  version: string
}

/** 資料來源缺口：某個 Agent 的某類資料為什麼比較少，以及使用者能做什麼（只描述事實，不修改使用者設定） */
export interface SourceGap {
  source: 'claude-code' | 'codex' | 'gemini' | 'antigravity' | 'copilot'
  /** 穩定的代碼，供測試與畫面辨識 */
  code: string
  /** info：來源本身的限制；attention：可能是設定問題，值得使用者確認 */
  level: 'info' | 'attention'
  message: string
  howTo?: string
}

/** 歷史遷移（本機資料庫 → 共用資料庫）的狀態（FR-15） */
export interface TransferStatus {
  state: 'idle' | 'running' | 'done' | 'failed'
  sessionsTotal: number
  sessionsDone: number
  messagesCopied: number
  startedAt: string | null
  finishedAt: string | null
  error: string | null
  /** 來源（本機）的連線摘要，不含密碼 */
  source: { host: string; port: number; database: string } | null
}
