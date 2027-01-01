// Google Antigravity（含 Antigravity IDE）對話紀錄，位於 ~/.gemini/<應用目錄>/（antigravity、antigravity-ide…）：
//   brain/<對話 UUID>/.system_generated/logs/transcript_full.jsonl（transcript.jsonl 為截斷版，只在沒有完整版時才讀）
//   conversations/<對話 UUID>.db → model 與 token（見 antigravity-db.ts）
//   conversation_summaries.db → 對話標題與子 Agent 關聯（摘要庫只在部分應用目錄，跨目錄以對話 UUID 查找）
// 新舊紀錄寫在哪個應用目錄無法分辨工具，一律歸為「Antigravity」。同一對話出現在多個目錄時，
// 以對話 UUID＋step_index 為去重鍵，只會計一次。
// 驗證狀態：本機只有 Antigravity IDE 的使用樣本；桌面程式、CLI 的紀錄位置與格式**未驗證**。
//
// 已驗證（本機 135 個對話、12039 行）：
//   - 每行一個 step：{ step_index, source, type, status, created_at, content?, thinking?, tool_calls? }
//   - created_at 為 ISO 8601 UTC（例如 2026-08-28T09:26:49Z）
//   - type = USER_INPUT：content 是 <USER_REQUEST>…</USER_REQUEST> 加上 <ADDITIONAL_METADATA>（含 Active Document 路徑）
//   - type = PLANNER_RESPONSE：模型回應；content／thinking 或 tool_calls[{ name, args }]
//   - transcript 沒有 model 與 token 欄位；取不到 .db 資料的回應只計次數與時間，費用顯示為「—」
//   - 子對話沒有 USER_INPUT；step 0 的 SYSTEM_MESSAGE 是主對話的派工內容（本機 11 個子對話）
// 工作目錄沒有明確欄位：由 USER_INPUT 的 Active Document 往上找最近的 .git 目錄推斷，找不到則不設定。

import { open, readdir, stat } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import type { AssistantFragment, ParsedLine, PromptEvent, ToolCallRecord, UsageRecord } from '../parser/transcript'
import { SOURCE_ANTIGRAVITY } from '../../shared/sources'
import { actionKindOf } from './action-kind'
import { readGenerations, readSummaries, type ConversationSummary, type Generation } from './antigravity-db'
import { antigravityFilePath } from './file-path'
import { linesWithOffset } from './lines'
import { skillNamesInText } from './skill-path'
import type { ParsedFile, SourceAdapter, SourceFile } from './types'

type Json = Record<string, any>

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)

const FULL = 'transcript_full.jsonl'
const TRUNCATED = 'transcript.jsonl'
const LOG_DIR = `.system_generated${sep}logs`
const HEAD_BYTES = 256 * 1024
const MAX_GIT_LEVELS = 20

export const isAntigravityName = (name: string): boolean => name === FULL || name === TRUNCATED

/** 路徑是否為 Antigravity 的對話紀錄（brain/<UUID>/.system_generated/logs/transcript*.jsonl） */
export function isAntigravityFile(filePath: string): boolean {
  return isAntigravityName(basename(filePath)) && dirname(filePath).endsWith(LOG_DIR)
}

/** 對話 UUID：logs → .system_generated → <UUID> */
export const antigravitySessionId = (filePath: string): string => basename(dirname(dirname(dirname(filePath))))

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory()
  } catch {
    return false
  }
}

/** 從檔案開頭的 Active Document 推斷專案目錄；結果依檔案快取（對話的專案不會改變） */
const cwdCache = new Map<string, string | undefined>()

export async function inferAntigravityCwd(filePath: string): Promise<string | undefined> {
  if (cwdCache.has(filePath)) return cwdCache.get(filePath)
  let cwd: string | undefined
  try {
    const fh = await open(filePath, 'r')
    try {
      const buf = Buffer.alloc(HEAD_BYTES)
      const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0)
      // 原始檔案是 JSON 字串，路徑內的反斜線為 \\ 跳脫
      const m = /Active Document: ([^"]*?) \([A-Z_]+\)/.exec(buf.toString('utf8', 0, bytesRead))
      if (m) {
        let doc: string | undefined
        try {
          doc = JSON.parse(`"${m[1]}"`)
        } catch {
          doc = undefined
        }
        if (doc) {
          let dir = dirname(doc)
          for (let i = 0; i < MAX_GIT_LEVELS; i++) {
            if (await isDir(`${dir}${sep}.git`)) {
              cwd = dir
              break
            }
            const parent = dirname(dir)
            if (parent === dir) break
            dir = parent
          }
        }
      }
    } finally {
      await fh.close()
    }
  } catch {
    // 讀不到就當作不知道專案
  }
  cwdCache.set(filePath, cwd)
  return cwd
}

/**
 * 讀取 SKILL.md 視為使用該 SKILL：只看 view_file 的 AbsolutePath 與 run_command 的 CommandLine。
 * 寫入類工具（write_to_file、replace_file_content）是在編輯 SKILL，不算使用；toolSummary 之類的說明文字也不採用。
 */
export function antigravitySkill(name: string, args: Json | undefined): string | undefined {
  if (!args) return undefined
  const target = name === 'view_file' ? args.AbsolutePath : name === 'run_command' ? args.CommandLine : undefined
  return typeof target === 'string' ? skillNamesInText(target)[0] : undefined
}

const REQUEST = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/
const SYSTEM_TAG = /^\s*<SYSTEM_MESSAGE>\s*|\s*<\/SYSTEM_MESSAGE>\s*$/g

/** 把每次生成的 model／用量分配到它產生的回應 step。一次生成含多個回應時，用量只掛在第一個，避免重複計算 */
function byStep(generations: Generation[], planners: Set<number>): Map<number, { model?: string; usage?: UsageRecord }> {
  const out = new Map<number, { model?: string; usage?: UsageRecord }>()
  for (const g of generations) {
    const steps = g.steps.filter((i) => planners.has(i)).sort((a, b) => a - b)
    steps.forEach((index, n) => {
      const cur = out.get(index) ?? {}
      cur.model ??= g.model
      if (n === 0 && g.usage) {
        cur.usage = cur.usage
          ? {
              inputTokens: cur.usage.inputTokens + g.usage.inputTokens,
              outputTokens: cur.usage.outputTokens + g.usage.outputTokens,
              cacheCreationTokens: 0,
              cacheReadTokens: cur.usage.cacheReadTokens + g.usage.cacheReadTokens
            }
          : { ...g.usage }
      }
      out.set(index, cur)
    })
  }
  return out
}

/** @param emitFrom 這個 byte offset 之前的行已處理過（或屬於基準線）：只用來補已寫入訊息的 model 與用量 */
export function parseAntigravityFile(content: Buffer, file: SourceFile, emitFrom = 0): ParsedFile {
  const events: ParsedLine[] = []
  const sessionId = antigravitySessionId(file.filePath)
  const child = file.subagentOf
  const lines: { start: number; o?: Json; invalid?: 'json' | 'shape' }[] = []

  for (const { text: line, start } of linesWithOffset(content)) {
    const t = line.trim()
    if (!t) continue
    try {
      const o: unknown = JSON.parse(t)
      if (o === null || typeof o !== 'object' || Array.isArray(o)) lines.push({ start, invalid: 'shape' })
      else lines.push({ start, o: o as Json })
    } catch {
      lines.push({ start, invalid: 'json' })
    }
  }

  const planners = new Set<number>()
  for (const { o } of lines) if (o?.type === 'PLANNER_RESPONSE' && typeof o.step_index === 'number') planners.add(o.step_index)
  const gen = file.companionDb ? readGenerations(file.companionDb) : undefined
  const usageByStep = byStep(gen?.ok ? gen.generations : [], planners)

  for (const { start, o, invalid } of lines) {
    const fresh = start >= emitFrom
    if (!o) {
      if (fresh) events.push({ kind: 'invalid', reason: invalid! })
      continue
    }
    const ts = str(o.created_at)
    if (!ts || Number.isNaN(Date.parse(ts)) || typeof o.step_index !== 'number') {
      if (fresh) events.push({ kind: 'ignored', reason: 'step:no-timestamp' })
      continue
    }
    const stepId = `step-${o.step_index}`

    if (o.type === 'PLANNER_RESPONSE') {
      const extra = usageByStep.get(o.step_index)
      if (!fresh) {
        if (extra) events.push({ kind: 'backfill', sessionId, messageId: stepId, model: extra.model, usage: extra.usage })
        continue
      }
      const toolCalls: ToolCallRecord[] = []
      if (Array.isArray(o.tool_calls)) {
        for (const c of o.tool_calls) {
          const name = str(c?.name)
          if (!name) continue
          const call: ToolCallRecord = { toolUseId: `${sessionId}:${stepId}:${toolCalls.length}`, name }
          if (c.args !== undefined) call.input = c.args
          const skill = antigravitySkill(name, c.args)
          if (skill) call.skillName = skill
          const changed = antigravityFilePath(name, c.args)
          if (changed) call.filePath = changed
          const kind = actionKindOf(name, c.args)
          if (kind) call.actionKind = kind
          toolCalls.push(call)
        }
      }
      const frag: AssistantFragment = {
        kind: 'assistant', sessionId, lineUuid: stepId, messageId: stepId, timestamp: ts, cwd: file.cwd,
        sidechain: !!child, model: extra?.model, usage: extra?.usage,
        text: typeof o.content === 'string' ? o.content : '', toolCalls
      }
      events.push(frag)
    } else if (!fresh) {
      continue
    } else if (o.type === 'USER_INPUT') {
      const raw = typeof o.content === 'string' ? o.content : ''
      const text = REQUEST.exec(raw)?.[1] ?? raw
      const command = /^\/([^\s/]+)/.exec(text)?.[1]
      const ev: PromptEvent = {
        kind: 'prompt', sessionId, lineUuid: stepId, timestamp: ts, cwd: file.cwd, text,
        sidechain: !!child, ...(child ? { keepSidechain: true } : { command })
      }
      events.push(ev)
    } else if (child && o.type === 'SYSTEM_MESSAGE' && o.step_index === 0 && str(o.content)) {
      // 子對話的派工內容：保存供時間軸顯示，不算使用者提問
      events.push({
        kind: 'prompt', sessionId, lineUuid: stepId, timestamp: ts, cwd: file.cwd, sidechain: true, keepSidechain: true,
        text: (o.content as string).replace(SYSTEM_TAG, '')
      })
    } else {
      events.push({ kind: 'ignored', reason: `step:${String(o.type)}` })
    }
  }
  // 放在最後：session 寫入之後才能更新標題與關聯
  if (file.title) events.push({ kind: 'session-title', sessionId, title: file.title })
  if (child) events.push({ kind: 'subagent', sessionId, parentSessionId: child.parentSessionId, agentName: child.agentName })
  return { events, groupKey: file.groupKey, incomplete: gen !== undefined && !gen.ok && gen.reason === 'retry' }
}

async function statFile(p: string): Promise<{ size: number; mtimeMs: number } | undefined> {
  try {
    const s = await stat(p)
    return s.isFile() ? { size: s.size, mtimeMs: Math.floor(s.mtimeMs) } : undefined
  } catch {
    return undefined
  }
}

async function subDirs(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort()
  } catch {
    return []
  }
}

/** root 可以是單一應用目錄（含 brain/）或其上層（例如 ~/.gemini） */
async function appDirs(root: string): Promise<string[]> {
  if (await isDir(join(root, 'brain'))) return [root]
  const out: string[] = []
  for (const name of await subDirs(root)) if (await isDir(join(root, name, 'brain'))) out.push(join(root, name))
  return out
}

/** 各應用目錄的摘要庫合併成一份：舊目錄沒有自己的摘要庫，同一對話的資料在另一個目錄 */
function mergeSummaries(apps: string[]): Map<string, ConversationSummary> {
  const out = new Map<string, ConversationSummary>()
  for (const app of apps) {
    for (const [id, s] of readSummaries(join(app, 'conversation_summaries.db'))) {
      const cur = out.get(id)
      out.set(id, {
        title: cur?.title ?? s.title,
        preview: cur?.preview ?? s.preview,
        parentSessionId: cur?.parentSessionId ?? s.parentSessionId,
        agentName: cur?.agentName ?? s.agentName
      })
    }
  }
  return out
}

/** title → preview → 子 Agent 名稱；都沒有就不給標題（畫面顯示「（未命名）」） */
function titleOf(s: ConversationSummary | undefined): string | undefined {
  if (!s) return undefined
  if (s.title ?? s.preview) return s.title ?? s.preview
  if (!s.parentSessionId) return undefined
  return s.agentName ? `子 Agent：${s.agentName}` : '子 Agent'
}

/** 標題併入變動判斷值：標題新增或改變時重讀該檔，讓已匯入的 session 補上標題 */
function textStamp(text: string | undefined): number {
  if (!text) return 0
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 1_000_003
  return h + 1
}

async function discoverAntigravity(root: string): Promise<SourceFile[]> {
  const out: SourceFile[] = []
  const apps = await appDirs(root)
  const summaries = mergeSummaries(apps)
  for (const app of apps) {
    for (const id of await subDirs(join(app, 'brain'))) {
      const logs = join(app, 'brain', id, '.system_generated', 'logs')
      let filePath = join(logs, FULL)
      let info = await statFile(filePath)
      if (!info) {
        filePath = join(logs, TRUNCATED)
        info = await statFile(filePath)
      }
      if (!info) continue
      const dbPath = join(app, 'conversations', `${id}.db`)
      const db = await statFile(dbPath)
      // Antigravity 開啟對話時會建立空的 -wal，只有有內容時才算變動
      const wal = db ? await statFile(`${dbPath}-wal`) : undefined
      const summary = summaries.get(id)
      const subagentOf = summary?.parentSessionId ? { parentSessionId: summary.parentSessionId, agentName: summary.agentName } : undefined
      const title = titleOf(summary)
      const cwd = await inferAntigravityCwd(filePath)
      out.push({
        filePath, groupKey: cwd ? basename(cwd) : 'antigravity', subagent: false, cwd,
        size: info.size, mtimeMs: info.mtimeMs,
        stamp: info.mtimeMs + (db?.mtimeMs ?? 0) + (wal && wal.size > 0 ? wal.mtimeMs : 0) + (subagentOf ? 1 : 0) + textStamp(title),
        companionDb: db ? dbPath : undefined,
        title,
        subagentOf
      })
    }
  }
  return out
}

export const antigravityAdapter: SourceAdapter = {
  id: SOURCE_ANTIGRAVITY,
  label: 'Antigravity',
  readMode: 'file',
  discover: discoverAntigravity,
  parseFile: parseAntigravityFile
}
