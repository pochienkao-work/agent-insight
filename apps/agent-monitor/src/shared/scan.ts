// 掃描與匯入的型別（主程序與畫面共用）

export type ScanMode = 'incremental' | 'import'

export interface IngestStats {
  /** 讀到的 assistant 片段數（同一則訊息會有多個片段） */
  assistantFragments: number
  messagesNew: number
  promptsNew: number
  usageNew: number
  toolCallsNew: number
  partsNew: number
  invalidLines: number
  ignoredLines: number
}

export interface ScanProgress {
  mode: ScanMode
  filesDone: number
  filesTotal: number
  messagesNew: number
}

export interface ScanSummary {
  mode: ScanMode
  /** 這次是否為第一次掃描：既有檔案只建立基準線，不匯入歷史資料 */
  baseline: boolean
  filesTotal: number
  filesWithNewData: number
  filesUnchanged: number
  filesBaselined: number
  filesFailed: number
  errors: { file: string; message: string }[]
  stats: IngestStats
  startedAt: string
  durationMs: number
}

export interface ScanStatus {
  running: boolean
  mode: ScanMode | null
  progress: ScanProgress | null
  lastSummary: ScanSummary | null
  lastError: string | null
  /** 第一次掃描建立基準線的時間；null 代表尚未掃描過 */
  baselineDoneAt: string | null
}
