// Claude Code transcript（*.jsonl）解析器：輸入單行，輸出標準化事件。
// 判定規則來自對實際 transcript 欄位結構的分析（見 .runtime/dev-pilot/claude-monitor-20261018/step-003-output.md）。

import { actionKindOf, type ActionKind } from '../sources/action-kind'

export const SOURCE_CLAUDE_CODE = 'claude-code'

/** 會變更檔案的工具；只對這些工具記錄 file_path（供 FR-08 推算 session 產出） */
export const FILE_CHANGE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

export interface UsageRecord {
  inputTokens: number
  outputTokens: number
  cacheCreationTokens: number
  cacheReadTokens: number
}

export interface ToolCallRecord {
  toolUseId: string
  name: string
  /** 僅檔案變更類工具會有 */
  filePath?: string
  /** 僅 Skill 工具會有 */
  skillName?: string
  /** 執行指令類工具的動作分類（test／lint／build／commit） */
  actionKind?: ActionKind
  /** 來源提供的原始工具參數；寫入前一律經 privacy/tool-input.ts 移除內容、遮罩、限長。不含執行結果 */
  input?: unknown
}

export interface AssistantFragment {
  kind: 'assistant'
  sessionId: string
  /** 該行自己的 uuid；同一則 API 訊息會被拆成多行，各行 uuid 不同 */
  lineUuid: string
  /** message.id：與 sessionId 組成去重鍵 */
  messageId: string
  timestamp: string
  cwd?: string
  model?: string
  requestId?: string
  /** attributionSkill：產生這則回應時啟用的 SKILL */
  skill?: string
  /** subagent（isSidechain）產生的訊息 */
  sidechain: boolean
  /** 同一則訊息的每個片段都帶有相同 usage；寫入時只取一次 */
  usage?: UsageRecord
  /** 只含 text 區塊，不含 thinking 與工具內容；可為空字串 */
  text: string
  toolCalls: ToolCallRecord[]
}

export interface PromptEvent {
  kind: 'prompt'
  sessionId: string
  lineUuid: string
  timestamp: string
  cwd?: string
  sidechain: boolean
  text: string
  /** 以斜線指令觸發時的指令名稱（不含斜線），例如 brainstorm */
  command?: string
  /** sidechain 的指示也要保存（子 Agent 獨立對話的派工內容，供時間軸顯示；不算使用者提問） */
  keepSidechain?: boolean
}

/** 只補已寫入訊息缺少的 model 與用量；訊息不存在時不建立（不匯入尚未匯入的歷史） */
export interface BackfillEvent {
  kind: 'backfill'
  sessionId: string
  messageId: string
  model?: string
  usage?: UsageRecord
}

/** 來自外部索引的 session 標題；只更新已存在的 session（不因標題建立 session） */
export interface SessionTitleEvent {
  kind: 'session-title'
  sessionId: string
  title: string
}

/** 子 Agent 對話與主對話的關聯；只更新已存在的 session */
export interface SubagentEvent {
  kind: 'subagent'
  sessionId: string
  parentSessionId: string
  agentName?: string
}

export interface TitleEvent {
  kind: 'title'
  sessionId: string
  title: string
  origin: 'ai' | 'custom'
}

export interface IgnoredEvent {
  kind: 'ignored'
  reason: string
}

export interface InvalidEvent {
  kind: 'invalid'
  reason: string
}

export type ParsedLine = AssistantFragment | PromptEvent | TitleEvent | BackfillEvent | SessionTitleEvent | SubagentEvent | IgnoredEvent | InvalidEvent

type Json = Record<string, any>

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)

const COMMAND_NAME = /<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/

export function parseLine(line: string): ParsedLine {
  const trimmed = line.trim()
  if (!trimmed) return { kind: 'ignored', reason: 'empty' }

  let o: Json
  try {
    o = JSON.parse(trimmed)
  } catch {
    return { kind: 'invalid', reason: 'json' }
  }
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return { kind: 'invalid', reason: 'shape' }

  switch (o.type) {
    case 'assistant':
      return parseAssistant(o)
    case 'user':
      return parseUser(o)
    case 'ai-title':
    case 'custom-title':
      return parseTitle(o)
    default:
      return { kind: 'ignored', reason: `type:${String(o.type)}` }
  }
}

function parseAssistant(o: Json): ParsedLine {
  const m = o.message
  const sessionId = str(o.sessionId)
  const lineUuid = str(o.uuid)
  const timestamp = str(o.timestamp)
  const messageId = str(m?.id)
  if (!m || m.role !== 'assistant') return { kind: 'ignored', reason: 'assistant:no-message' }
  if (!sessionId || !lineUuid) return { kind: 'ignored', reason: 'assistant:no-ids' }
  if (!timestamp) return { kind: 'ignored', reason: 'assistant:no-timestamp' }
  if (!messageId) return { kind: 'ignored', reason: 'assistant:no-message-id' }

  const texts: string[] = []
  const toolCalls: ToolCallRecord[] = []
  if (Array.isArray(m.content)) {
    for (const block of m.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
        texts.push(block.text)
      } else if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        const call: ToolCallRecord = { toolUseId: block.id, name: block.name }
        const input = (block.input ?? {}) as Json
        if (block.input !== undefined) call.input = block.input
        if (FILE_CHANGE_TOOLS.has(block.name)) call.filePath = str(input.file_path) ?? str(input.notebook_path)
        if (block.name === 'Skill') call.skillName = str(input.skill)
        const kind = actionKindOf(block.name, input)
        if (kind) call.actionKind = kind
        toolCalls.push(call)
      }
    }
  }

  let usage: UsageRecord | undefined
  if (m.usage && typeof m.usage === 'object') {
    usage = {
      inputTokens: num(m.usage.input_tokens),
      outputTokens: num(m.usage.output_tokens),
      cacheCreationTokens: num(m.usage.cache_creation_input_tokens),
      cacheReadTokens: num(m.usage.cache_read_input_tokens)
    }
  }

  return {
    kind: 'assistant',
    sessionId,
    lineUuid,
    messageId,
    timestamp,
    cwd: str(o.cwd),
    model: str(m.model),
    requestId: str(o.requestId),
    skill: str(o.attributionSkill),
    sidechain: o.isSidechain === true,
    usage,
    text: texts.join('\n'),
    toolCalls
  }
}

function parseUser(o: Json): ParsedLine {
  const m = o.message
  const sessionId = str(o.sessionId)
  const lineUuid = str(o.uuid)
  const timestamp = str(o.timestamp)
  if (!m || m.role !== 'user') return { kind: 'ignored', reason: 'user:no-message' }
  if (o.isMeta === true) return { kind: 'ignored', reason: 'user:meta' }
  if (!sessionId || !lineUuid) return { kind: 'ignored', reason: 'user:no-ids' }
  if (!timestamp) return { kind: 'ignored', reason: 'user:no-timestamp' }

  let text: string
  if (typeof m.content === 'string') {
    text = m.content
  } else if (Array.isArray(m.content)) {
    // 含 tool_result 的是工具回傳，不是使用者提問
    if (m.content.some((b: Json) => b?.type === 'tool_result')) return { kind: 'ignored', reason: 'user:tool-result' }
    text = m.content
      .filter((b: Json) => b?.type === 'text' && typeof b.text === 'string')
      .map((b: Json) => b.text)
      .join('\n')
  } else {
    return { kind: 'ignored', reason: 'user:no-content' }
  }

  text = text.trim()
  if (!text) return { kind: 'ignored', reason: 'user:empty' }
  // 由系統產生的內容，不是使用者輸入
  if (text.startsWith('<local-command-') || text.startsWith('<system-reminder>')) {
    return { kind: 'ignored', reason: 'user:system-text' }
  }

  return {
    kind: 'prompt',
    sessionId,
    lineUuid,
    timestamp,
    cwd: str(o.cwd),
    sidechain: o.isSidechain === true,
    text,
    command: COMMAND_NAME.exec(text)?.[1]
  }
}

function parseTitle(o: Json): ParsedLine {
  const sessionId = str(o.sessionId)
  const title = str(o.type === 'ai-title' ? o.aiTitle : o.customTitle)
  if (!sessionId || !title) return { kind: 'ignored', reason: 'title:missing' }
  return { kind: 'title', sessionId, title, origin: o.type === 'ai-title' ? 'ai' : 'custom' }
}
