// Gemini CLI 對話紀錄：~/.gemini/tmp/<專案>/chats/session-*.jsonl
//
// 已驗證（本機 18 個樣本，見 step-001-output.md 1.2）：
//   - 第一行是 { sessionId, projectHash, startTime, lastUpdated, kind }
//   - 之後的行是 { "$set": { lastUpdated, messages: [{ id, timestamp, type, content }] } }（整批更新，不是單純追加）
//   - 樣本中的訊息 type 只有 "user"；沒有 model／token／工具欄位
// 未驗證（本機沒有樣本，依 Gemini CLI 公開的紀錄格式推測，樣本出現後需校正）：
//   - type 為 "gemini" 的回應訊息可能帶 model、tokens{input,output,cached,thoughts,tool,total}、toolCalls[{id,name}]
// SKILL：toolCalls 中 name 為 activate_skill 時取 args.name（未驗證）；其他呼叫的參數含 .../<名稱>/SKILL.md 時取該名稱。
// 缺少 token／model 時只寫入訊息與時間，費用由查詢層顯示為「—」。
// Antigravity 的紀錄雖然也在 ~/.gemini 底下，但屬於獨立來源（antigravity.ts），這裡只讀 chats/session-*.jsonl。

import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { AssistantFragment, ParsedLine, PromptEvent, ToolCallRecord, UsageRecord } from '../parser/transcript'
import { actionKindOf } from './action-kind'
import { linesWithOffset, walkFiles } from './lines'
import { skillNamesInText } from './skill-path'
import type { ParsedFile, SourceAdapter, SourceFile } from './types'

export const SOURCE_GEMINI = 'gemini'

type Json = Record<string, any>

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** content 可能是字串，或 [{ text }] 之類的片段陣列 */
function contentText(c: unknown): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((x) => (typeof x === 'string' ? x : typeof x?.text === 'string' ? x.text : '')).filter(Boolean).join('\n')
  if (c && typeof c === 'object' && typeof (c as Json).text === 'string') return (c as Json).text
  return ''
}

/** Gemini 的 tokens 轉成與 Claude 相同語意：input 為未快取輸入；thoughts 屬輸出（推測，未驗證） */
export function geminiUsage(t: Json): UsageRecord | undefined {
  if (!t || typeof t !== 'object') return undefined
  const input = num(t.input)
  const cached = Math.min(num(t.cached), input)
  const output = num(t.output) + num(t.thoughts)
  if (input + output + cached === 0) return undefined
  return { inputTokens: input - cached, outputTokens: output, cacheCreationTokens: 0, cacheReadTokens: cached }
}

export function parseGeminiFile(content: Buffer, file: SourceFile, _emitFrom: number): ParsedFile {
  const events: ParsedLine[] = []
  let sessionId: string | undefined
  const byId = new Map<string, Json>() // 同一個 id 以最後出現的為準（$set 會整批取代）
  const order: string[] = []

  const upsert = (m: Json) => {
    const id = str(m.id)
    if (!id) return
    if (!byId.has(id)) order.push(id)
    byId.set(id, m)
  }

  for (const { text: line } of linesWithOffset(content)) {
    const t = line.trim()
    if (!t) continue
    let o: Json
    try {
      o = JSON.parse(t)
    } catch {
      events.push({ kind: 'invalid', reason: 'json' })
      continue
    }
    if (o === null || typeof o !== 'object' || Array.isArray(o)) {
      events.push({ kind: 'invalid', reason: 'shape' })
      continue
    }
    if (o.$set && typeof o.$set === 'object') {
      if (Array.isArray(o.$set.messages)) for (const m of o.$set.messages) if (m && typeof m === 'object') upsert(m)
    } else if (str(o.sessionId) && !o.type) {
      sessionId = str(o.sessionId)
    } else if (str(o.id) && str(o.type) && str(o.timestamp)) {
      upsert(o) // 單獨一行一則訊息的格式
    } else {
      events.push({ kind: 'ignored', reason: 'line' })
    }
  }

  sessionId ??= basename(file.filePath).replace(/\.jsonl$/, '')
  for (const id of order) {
    const m = byId.get(id)!
    const ts = str(m.timestamp)
    if (!ts || Number.isNaN(Date.parse(ts))) {
      events.push({ kind: 'ignored', reason: 'message:no-timestamp' })
      continue
    }
    if (m.type === 'user') {
      const text = contentText(m.content)
      const ev: PromptEvent = { kind: 'prompt', sessionId, lineUuid: id, timestamp: ts, cwd: file.cwd, sidechain: false, text }
      events.push(ev)
    } else if (m.type === 'gemini' || m.type === 'model' || m.type === 'assistant') {
      const toolCalls: ToolCallRecord[] = []
      if (Array.isArray(m.toolCalls)) {
        for (const c of m.toolCalls) {
          const name = str(c?.name)
          if (!name) continue
          const call: ToolCallRecord = { toolUseId: `${sessionId}:${str(c.id) ?? `${id}:${toolCalls.length}`}`, name }
          if (c.args !== undefined) call.input = c.args
          // activate_skill 的 args.name 為 SKILL 名稱（推測，本機樣本無工具紀錄）；否則以讀取 SKILL.md 的路徑推斷
          const skill = name === 'activate_skill' ? str(c.args?.name) : skillNamesInText(JSON.stringify(c.args ?? ''))[0]
          if (skill) call.skillName = skill
          const kind = actionKindOf(name, c.args)
          if (kind) call.actionKind = kind
          toolCalls.push(call)
        }
      }
      const frag: AssistantFragment = {
        kind: 'assistant', sessionId, lineUuid: id, messageId: id, timestamp: ts, cwd: file.cwd,
        model: str(m.model), sidechain: false, usage: geminiUsage(m.tokens), text: contentText(m.content), toolCalls
      }
      events.push(frag)
    } else {
      events.push({ kind: 'ignored', reason: `message:${String(m.type)}` })
    }
  }
  return { events, groupKey: file.groupKey }
}

/** 專案目錄底下的 .project_root 記錄了專案的實際路徑（單行文字） */
async function readProjectRoot(projectDir: string): Promise<string | undefined> {
  try {
    const t = (await readFile(join(projectDir, '.project_root'), 'utf8')).trim()
    return t || undefined
  } catch {
    return undefined
  }
}

export const geminiAdapter: SourceAdapter = {
  id: SOURCE_GEMINI,
  label: 'Gemini',
  readMode: 'file',
  async discover(root: string): Promise<SourceFile[]> {
    // root 可以是 ~/.gemini/tmp 或其上層 ~/.gemini
    const files = await walkFiles(root, (n) => /^session-.*\.jsonl$/.test(n))
    const cwdCache = new Map<string, string | undefined>()
    const out: SourceFile[] = []
    for (const f of files) {
      const chatsDir = dirname(f.path)
      if (basename(chatsDir) !== 'chats') continue // 只處理 <專案>/chats/ 底下的對話
      const projectDir = dirname(chatsDir)
      if (!cwdCache.has(projectDir)) cwdCache.set(projectDir, await readProjectRoot(projectDir))
      out.push({
        filePath: f.path, groupKey: basename(projectDir), subagent: false, cwd: cwdCache.get(projectDir),
        size: f.size, mtimeMs: f.mtimeMs
      })
    }
    return out
  },
  parseFile: parseGeminiFile
}
