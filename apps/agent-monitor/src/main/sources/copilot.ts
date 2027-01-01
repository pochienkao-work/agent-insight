// GitHub Copilot Chat（VS Code）對話紀錄：<workspaceStorage>/<hash>/chatSessions/*.jsonl
//
// 已驗證（本機 22 個檔，見 step-001-output.md 1.3）：
//   - 每個檔案第一行是 { kind: 0, v: { version, creationDate, sessionId, responderUsername, requests: [], ... } }
//   - 本機所有檔案的 requests 都是空陣列，**沒有任何實際對話可供驗證**
// 未驗證（依 VS Code 的聊天紀錄結構推測，取得真實樣本後必須校正）：
//   - 後續行為對快照的更新：{ kind: 1, k: [路徑], v: 值 }＝設定、{ kind: 2, k: [路徑], v: [項目], i?: 位置 }＝插入／追加
//   - requests[]：{ requestId, timestamp(毫秒), message{ text }, response[], modelId, result{ metadata, usage } }
//   - 回應項目：{ value } 或 { kind: 'markdownContent', content{ value } }；工具呼叫 { kind: 'toolInvocationSerialized', toolId, toolCallId }
//   - 用量可能在 result.usage{ promptTokens, completionTokens }；沒有時只計次數與時間
// 缺少 token／model 時只寫入訊息與時間，費用由查詢層顯示為「—」。

import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AssistantFragment, ParsedLine, PromptEvent, ToolCallRecord, UsageRecord } from '../parser/transcript'
import { linesWithOffset, walkFiles } from './lines'
import type { ParsedFile, SourceAdapter, SourceFile } from './types'

export const SOURCE_COPILOT = 'copilot'

type Json = Record<string, any>

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** 依路徑（物件鍵／陣列索引）設定值；路徑中途不存在時略過 */
function setAt(root: Json, path: unknown[], value: unknown): void {
  let cur: any = root
  for (let i = 0; i < path.length - 1; i++) {
    cur = cur?.[path[i] as any]
    if (cur === undefined || cur === null) return
  }
  const last = path[path.length - 1] as any
  if (cur && typeof cur === 'object') cur[last] = value
}

function pushAt(root: Json, path: unknown[], items: unknown[], index?: number): void {
  let cur: any = root
  for (const p of path) {
    cur = cur?.[p as any]
    if (cur === undefined || cur === null) return
  }
  if (!Array.isArray(cur)) return
  if (typeof index === 'number' && index >= 0 && index <= cur.length) cur.splice(index, 0, ...items)
  else cur.push(...items)
}

/** 依序套用快照與後續更新，還原最終狀態 */
export function replayCopilotLog(content: Buffer, invalid: () => void): Json | undefined {
  let state: Json | undefined
  for (const { text } of linesWithOffset(content)) {
    const t = text.trim()
    if (!t) continue
    let o: Json
    try {
      o = JSON.parse(t)
    } catch {
      invalid()
      continue
    }
    if (o === null || typeof o !== 'object') continue
    if (o.kind === 0 && o.v && typeof o.v === 'object') state = o.v
    else if (!state) continue
    else if (o.kind === 1 && Array.isArray(o.k)) setAt(state, o.k, o.v)
    else if (o.kind === 2 && Array.isArray(o.k) && Array.isArray(o.v)) pushAt(state, o.k, o.v, typeof o.i === 'number' ? o.i : undefined)
  }
  return state
}

function responseText(response: unknown): string {
  if (!Array.isArray(response)) return ''
  const out: string[] = []
  for (const r of response) {
    if (typeof r?.value === 'string') out.push(r.value)
    else if (typeof r?.content?.value === 'string') out.push(r.content.value)
  }
  return out.join('')
}

function toolCallsOf(response: unknown, requestId: string): ToolCallRecord[] {
  if (!Array.isArray(response)) return []
  const out: ToolCallRecord[] = []
  for (const r of response) {
    if (r?.kind === 'toolInvocationSerialized') {
      const name = str(r.toolId)
      if (name) out.push({ toolUseId: `${requestId}:${str(r.toolCallId) ?? out.length}`, name })
    }
  }
  return out
}

function usageOf(result: Json | undefined): UsageRecord | undefined {
  const u = result?.usage ?? result?.metadata?.usage
  if (!u || typeof u !== 'object') return undefined
  const input = num(u.promptTokens)
  const output = num(u.completionTokens)
  if (input + output === 0) return undefined
  return { inputTokens: input, outputTokens: output, cacheCreationTokens: 0, cacheReadTokens: 0 }
}

export function parseCopilotFile(content: Buffer, file: SourceFile, _emitFrom: number): ParsedFile {
  const events: ParsedLine[] = []
  const state = replayCopilotLog(content, () => events.push({ kind: 'invalid', reason: 'json' }))
  if (!state) return { events, groupKey: file.groupKey }

  const sessionId = str(state.sessionId) ?? basename(file.filePath).replace(/\.jsonl$/, '')
  const requests: Json[] = Array.isArray(state.requests) ? state.requests : []
  for (const [idx, r] of requests.entries()) {
    const requestId = str(r?.requestId) ?? `${sessionId}:${idx}`
    const ms = typeof r?.timestamp === 'number' ? r.timestamp : typeof state.creationDate === 'number' ? state.creationDate : NaN
    if (!Number.isFinite(ms)) {
      events.push({ kind: 'ignored', reason: 'request:no-timestamp' })
      continue
    }
    const ts = new Date(ms).toISOString()
    const promptText = str(r?.message?.text) ?? ''
    if (promptText) {
      const p: PromptEvent = { kind: 'prompt', sessionId, lineUuid: `${requestId}:q`, timestamp: ts, cwd: file.cwd, sidechain: false, text: promptText }
      events.push(p)
    }
    // 有回應內容、模型或用量任一項才算一則 assistant 訊息（尚未回應的請求不計）
    const text = responseText(r?.response)
    const usage = usageOf(r?.result)
    const model = str(r?.modelId)
    if (text || usage || model) {
      const a: AssistantFragment = {
        kind: 'assistant', sessionId, lineUuid: `${requestId}:a`, messageId: `${requestId}:a`, timestamp: ts, cwd: file.cwd,
        model, sidechain: false, usage, text, toolCalls: toolCallsOf(r?.response, requestId)
      }
      events.push(a)
    }
  }
  return { events, groupKey: file.groupKey }
}

/** workspace.json 的 folder 是 file:/// URI，轉回本機路徑 */
async function readWorkspaceFolder(hashDir: string): Promise<string | undefined> {
  try {
    const j = JSON.parse(await readFile(join(hashDir, 'workspace.json'), 'utf8'))
    const folder = str(j?.folder)
    if (!folder) return undefined
    return folder.startsWith('file:') ? fileURLToPath(folder) : folder
  } catch {
    return undefined
  }
}

export const copilotAdapter: SourceAdapter = {
  id: SOURCE_COPILOT,
  label: 'Copilot',
  readMode: 'file',
  async discover(root: string): Promise<SourceFile[]> {
    const files = await walkFiles(root, (n) => n.endsWith('.jsonl'))
    const cwdCache = new Map<string, string | undefined>()
    const out: SourceFile[] = []
    for (const f of files) {
      const dir = dirname(f.path)
      if (basename(dir) !== 'chatSessions') continue // 只處理 <hash>/chatSessions/ 底下的對話
      const hashDir = dirname(dir)
      if (!cwdCache.has(hashDir)) cwdCache.set(hashDir, await readWorkspaceFolder(hashDir))
      out.push({ filePath: f.path, groupKey: basename(hashDir), subagent: false, cwd: cwdCache.get(hashDir), size: f.size, mtimeMs: f.mtimeMs })
    }
    return out
  },
  parseFile: parseCopilotFile
}
