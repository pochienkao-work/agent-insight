import type { ParsedLine } from '../parser/transcript'

import type { SourceId } from '../../shared/sources'

export type { SourceId }

export interface SourceFile {
  filePath: string
  /** 專案分組鍵（Claude 為 projects 底下第一層資料夾；其他來源由 adapter 決定） */
  groupKey: string
  /** 位於 subagent 目錄之下 */
  subagent: boolean
  /** 列舉時就能得知的專案工作目錄（例如 Gemini 的 .project_root、VS Code 的 workspace.json） */
  cwd?: string
  /** 列舉時就能取得的 session 標題（sessionId → 標題），例如 Codex 的 session_index.jsonl；所有檔案共用同一份 */
  sessionTitles?: ReadonlyMap<string, string>
  size: number
  mtimeMs: number
  /** 判斷「檔案是否變動」用的值；省略時用 mtimeMs。有伴隨資料（例如 Antigravity 的 .db）的來源用它一併偵測 */
  stamp?: number
  /** 伴隨的資料庫檔（Antigravity 的對話 .db，內含 model 與 token） */
  companionDb?: string
  /** 這個檔案所屬 session 的標題（來自紀錄檔以外的索引，例如 Antigravity 的摘要庫） */
  title?: string
  /** 子 Agent 對話：主對話與子 Agent 名稱 */
  subagentOf?: { parentSessionId: string; agentName?: string }
}

export interface ParsedFile {
  events: ParsedLine[]
  /** 解析檔案內容後才知道的專案分組鍵（例如 Codex 的 cwd）；未提供則用 SourceFile.groupKey */
  groupKey?: string
  /** 伴隨資料暫時讀不到：下次掃描即使檔案沒有變動也要重讀 */
  incomplete?: boolean
}

/**
 * 一個來源 Agent 的紀錄讀取方式。
 * - lines：檔案只會往後追加，以 byte offset 增量讀取，逐行獨立解析（Claude）。
 * - file：整個檔案讀入後解析（內容可能是狀態化的、被取代式更新的，或被壓縮）；
 *   寫入本來就是冪等的，所以檔案變動時整檔重解析即可。emitFrom 之前的行只用來還原狀態、不輸出事件。
 */
export interface SourceAdapter {
  id: SourceId
  label: string
  readMode: 'lines' | 'file'
  /** 列舉 root 底下的紀錄檔；目錄不存在時回傳空陣列 */
  discover(root: string): Promise<SourceFile[]>
  /** readMode = 'lines'：解析單行 */
  parseLine?(line: string): ParsedLine
  /**
   * readMode = 'file'：解析整個檔案。
   * @param emitFrom 檔案（解壓後）內的 byte offset；小於此位置的行只還原狀態，不輸出事件
   */
  parseFile?(content: Buffer, file: SourceFile, emitFrom: number): ParsedFile
}

/** 一個來源 + 要讀取的目錄 */
export interface SourceRoot {
  adapter: SourceAdapter
  root: string
}
