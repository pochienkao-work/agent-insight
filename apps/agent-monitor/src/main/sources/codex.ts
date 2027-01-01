// Codex（CLI、VS Code 擴充共用）rollout 紀錄解析。
// 欄位結構來自對實際紀錄的結構調查（見 .runtime/dev-pilot/agent-multisource-20261019/step-001-output.md 1.1）：
// - 每行 { ordinal, timestamp, type, payload{ type, ... } }
// - 用量在 event_msg/token_count：last_token_usage 是這一次呼叫的用量，total_token_usage 是累計值；
//   同一個累計值可能重複出現，所以只在累計值改變時記一次
// - input_tokens 已包含 cached_input_tokens；output_tokens 已包含 reasoning_output_tokens
// 一個 token_count 對應一次模型呼叫，等同 Claude 的一則 assistant 訊息（API message）。

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AssistantFragment, ParsedLine, PromptEvent, ToolCallRecord, UsageRecord } from '../parser/transcript'
import { actionKindOf } from './action-kind'
import { codexPatchFilePath } from './file-path'
import { linesWithOffset, walkFiles } from './lines'
import { skillNamesInText } from './skill-path'
import type { ParsedFile, SourceAdapter, SourceFile } from './types'

export const SOURCE_CODEX = 'codex'

type Json = Record<string, any>

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** 這些 XML 樣式的標籤由 Codex 自動注入，不是使用者提問 */
const INJECTED_TAGS = new Set(['skill', 'user_instructions', 'environment_context', 'recommended_plugins', 'turn_aborted'])
const WRAPPER = /^<([a-z][a-z0-9_-]*)[ >]/

/** 自動注入的 user 訊息（環境資訊、AGENTS.md 內容等）不計為提問 */
export function isInjectedUserText(text: string): boolean {
  const t = text.trimStart()
  if (t.startsWith('# AGENTS.md instructions')) return true
  const m = WRAPPER.exec(t)
  return !!m && (INJECTED_TAGS.has(m[1]) || m[1].includes('_'))
}

/** Codex 注入的 <skill><name>…</name>…</skill> 訊息中的 SKILL 名稱（本機樣本未見，依注入標籤格式推測） */
const SKILL_TAG_NAME = /^\s*<skill[ >][\s\S]*?<name>\s*([^<\s]+)\s*<\/name>/

export function skillNameOfInjected(text: string): string | undefined {
  return SKILL_TAG_NAME.exec(text)?.[1]
}

/** 工具呼叫的參數文字：function_call 為 arguments 字串，custom_tool_call 為 input */
function callArgsText(p: Json): string {
  const a = p.arguments ?? p.input
  return typeof a === 'string' ? a : a === undefined ? '' : JSON.stringify(a)
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const c of content) if (c && typeof c.text === 'string' && c.text.length > 0) parts.push(c.text)
  return parts.join('\n')
}

/** 轉成與 Claude 相同的用量欄位語意：input 為「未快取」輸入；reasoning 已含在 output 內 */
export function toUsage(u: Json): UsageRecord {
  const cached = num(u.cached_input_tokens)
  const cacheWrite = num(u.cache_write_input_tokens)
  return {
    inputTokens: Math.max(0, num(u.input_tokens) - cached - cacheWrite),
    outputTokens: num(u.output_tokens),
    cacheCreationTokens: cacheWrite,
    cacheReadTokens: cached
  }
}

/**
 * 提問開頭的斜線指令名稱（Codex 沒有 Claude 的 <command-name> 標籤，指令以純文字出現在提問開頭）。
 * 名稱後必須是空白或結尾，避免把 /usr/bin 之類的路徑誤判為指令。
 */
const SLASH_COMMAND = /^\/([A-Za-z][\w:.-]*)(?=\s|$)/

export function slashCommandOf(text: string): string | undefined {
  return SLASH_COMMAND.exec(text.trimStart())?.[1]
}

/**
 * 讀取 Codex 的 session_index.jsonl（每行 { id, thread_name, updated_at }），回傳 id → 標題。
 * 同一個 id 出現多次時以最後一筆為準；檔案不存在或壞行一律略過（標題只是補充資訊，不影響用量採集）。
 */
export async function readCodexTitles(indexPath: string): Promise<Map<string, string>> {
  const titles = new Map<string, string>()
  let text: string
  try {
    text = await readFile(indexPath, 'utf8')
  } catch {
    return titles
  }
  for (const l of text.split('\n')) {
    const t = l.trim()
    if (!t) continue
    try {
      const o = JSON.parse(t)
      const id = str(o?.id)
      const name = str(o?.thread_name)?.trim()
      if (id && name) titles.set(id, name)
    } catch {
      // 壞行略過
    }
  }
  return titles
}

/** 專案分組鍵：cwd 的非英數字元換成 -（與 Claude 的資料夾命名習慣一致） */
export function groupKeyOfCwd(cwd: string | undefined): string {
  return cwd ? cwd.replace(/[^a-zA-Z0-9]/g, '-') : '(unknown)'
}

export function parseCodexFile(content: Buffer, file: SourceFile, emitFrom: number): ParsedFile {
  const events: ParsedLine[] = []
  let rid: string | undefined
  let sessionId: string | undefined
  let cwd: string | undefined
  let model: string | undefined
  let sidechain = false
  let prevTotal: number | null = null
  let pendingTexts: string[] = []
  let pendingTools: ToolCallRecord[] = []
  let pendingTs: string | undefined

  for (const { text: line, start } of linesWithOffset(content)) {
    const emit = start >= emitFrom
    const trimmed = line.trim()
    if (!trimmed) {
      if (emit) events.push({ kind: 'ignored', reason: 'empty' })
      continue
    }
    let o: Json
    try {
      o = JSON.parse(trimmed)
    } catch {
      if (emit) events.push({ kind: 'invalid', reason: 'json' })
      continue
    }
    if (o === null || typeof o !== 'object' || Array.isArray(o)) {
      if (emit) events.push({ kind: 'invalid', reason: 'shape' })
      continue
    }
    const p: Json = o.payload && typeof o.payload === 'object' ? o.payload : {}
    const ts = str(o.timestamp)
    const ordinal = o.ordinal ?? start
    let handled = false

    if (o.type === 'session_meta') {
      rid = str(p.id) ?? rid
      sessionId = str(p.session_id) ?? rid
      cwd = str(p.cwd) ?? cwd
      sidechain = typeof p.source === 'object' && p.source !== null && 'subagent' in p.source
      handled = true
    } else if (o.type === 'turn_context') {
      model = str(p.model) ?? model
      cwd = str(p.cwd) ?? cwd
      handled = true
    } else if (o.type === 'response_item' && ts && rid && sessionId) {
      if (p.type === 'message' && p.role === 'user') {
        const text = textOf(p.content)
        const injectedSkill = text ? skillNameOfInjected(text) : undefined
        if (injectedSkill) {
          pendingTools.push({ toolUseId: `${rid}:skill:${ordinal}`, name: 'skill', skillName: injectedSkill })
          pendingTs ??= ts
          handled = true
        } else if (text && !isInjectedUserText(text)) {
          if (emit) {
            const ev: PromptEvent = {
              kind: 'prompt', sessionId, lineUuid: `${rid}:${ordinal}`, timestamp: ts, cwd, sidechain, text,
              command: slashCommandOf(text)
            }
            events.push(ev)
          }
          handled = true
        }
      } else if (p.type === 'message' && p.role === 'assistant') {
        const text = textOf(p.content)
        if (text) pendingTexts.push(text)
        pendingTs ??= ts
        handled = true
      } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        const name = str(p.name)
        const id = str(p.call_id) ?? str(p.id)
        if (name && id) {
          const call: ToolCallRecord = { toolUseId: `${rid}:${id}`, name }
          // 讀取 .../skills/<name>/SKILL.md 視為使用該 SKILL；一次呼叫讀多個時只取第一個
          const argsText = callArgsText(p)
          if (argsText) call.input = argsText
          const skill = skillNamesInText(argsText)[0]
          if (skill) call.skillName = skill
          // apply_patch 變更的檔案（只記路徑；格式未用本機樣本驗證，見 file-path.ts）
          const changed = codexPatchFilePath(name, argsText)
          if (changed) call.filePath = changed
          const kind = actionKindOf(name, argsText)
          if (kind) call.actionKind = kind
          pendingTools.push(call)
        }
        pendingTs ??= ts
        handled = true
      }
    } else if (o.type === 'event_msg' && p.type === 'token_count' && p.info && ts && rid && sessionId) {
      const total = p.info.total_token_usage?.total_tokens
      const last = p.info.last_token_usage
      if (last && typeof last === 'object' && total !== prevTotal) {
        prevTotal = typeof total === 'number' ? total : prevTotal
        if (emit) {
          const id = `${rid}:${ordinal}`
          const frag: AssistantFragment = {
            kind: 'assistant',
            sessionId,
            lineUuid: id,
            messageId: id,
            timestamp: pendingTs ?? ts,
            cwd,
            model,
            sidechain,
            usage: toUsage(last),
            text: pendingTexts.join('\n'),
            toolCalls: pendingTools
          }
          events.push(frag)
        }
        pendingTexts = []
        pendingTools = []
        pendingTs = undefined
        handled = true
      }
    }

    if (!handled && emit) events.push({ kind: 'ignored', reason: `type:${String(o.type)}/${String(p.type)}` })
  }

  // 標題來自 session_index.jsonl（rollout 本身沒有標題）。只在本次有輸出提問／回應時才附上，
  // 避免寫入沒有時間範圍的 session。index 的 id 為 rollout 的 session id（本機實測 2/2 相符）。
  const title = (rid && file.sessionTitles?.get(rid)) || (sessionId && file.sessionTitles?.get(sessionId))
  if (title && sessionId && events.some((e) => e.kind === 'prompt' || e.kind === 'assistant')) {
    // 索引無法區分 AI 產生或使用者自訂，統一視為 'ai'（Codex 沒有其他標題來源可互相覆蓋）
    events.push({ kind: 'title', sessionId, title, origin: 'ai' })
  }

  return { events, groupKey: groupKeyOfCwd(cwd) }
}

export interface CodexReconciliation {
  /** rollout 自己回報的累計 token（最後一個 total_token_usage.total_tokens；input 已含快取、output 已含 reasoning） */
  reported: number
  /** 本解析器實際記錄的 token 合計（未快取輸入 + 快取讀取 + 快取寫入 + 輸出） */
  recorded: number
  /** recorded - reported；0 表示完全一致 */
  diff: number
  /** 實際記錄的模型呼叫次數（對應 usage 筆數） */
  calls: number
}

/**
 * 用量對帳（內部一致性）：以 rollout 自己回報的累計值，檢查本解析器的去重與加總有沒有漏算或重複。
 * 這只能證明「解析 = rollout 自己的帳」，**不等於**與 OpenAI 帳單或 Codex 介面顯示的數字一致（那需要外部對照值）。
 */
export function reconcileCodexRollout(content: Buffer): CodexReconciliation {
  // 累計值可能在同一個 rollout 內重置（實測 96 檔中有 1 檔從 7,002,365 掉回 163,718，推測為接續／分支 session）。
  // 重置前的最後值要併入，否則會誤判為『多記』。
  let reported = 0
  let segment = 0
  for (const { text } of linesWithOffset(content)) {
    const t = text.trim()
    if (!t.includes('token_count')) continue
    try {
      const o = JSON.parse(t)
      const total = o?.payload?.info?.total_token_usage?.total_tokens
      if (o?.type === 'event_msg' && o.payload?.type === 'token_count' && typeof total === 'number') {
        if (total < segment) reported += segment
        segment = total
      }
    } catch {
      // 壞行由 parseCodexFile 計為 invalid，這裡略過
    }
  }
  reported += segment
  let recorded = 0
  let calls = 0
  const { events } = parseCodexFile(content, { filePath: '', groupKey: '', subagent: false, size: 0, mtimeMs: 0 }, 0)
  for (const e of events) {
    if (e.kind === 'assistant' && e.usage) {
      recorded += e.usage.inputTokens + e.usage.cacheReadTokens + e.usage.cacheCreationTokens + e.usage.outputTokens
      calls++
    }
  }
  return { reported, recorded, diff: recorded - reported, calls }
}

/** Codex：~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl（較舊的為 .jsonl.zst 壓縮檔） */
export const codexAdapter: SourceAdapter = {
  id: SOURCE_CODEX,
  label: 'Codex',
  readMode: 'file',
  async discover(root: string): Promise<SourceFile[]> {
    const files = await walkFiles(root, (n) => /^rollout-.*\.jsonl(\.zst)?$/.test(n))
    // 索引在 sessions 的上一層（~/.codex/session_index.jsonl）
    const sessionTitles = files.length > 0 ? await readCodexTitles(join(dirname(root), 'session_index.jsonl')) : undefined
    return files.map((f) => ({ filePath: f.path, groupKey: '', subagent: false, sessionTitles, size: f.size, mtimeMs: f.mtimeMs }))
  },
  parseFile: parseCodexFile
}
