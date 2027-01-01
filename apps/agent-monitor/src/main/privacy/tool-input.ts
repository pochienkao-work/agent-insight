// 工具呼叫的指令與參數：寫入資料庫前的處理（plan antigravity-source-20261203 / step-004）。
// 順序固定：移除內容 → 遮罩 → 限長。不論本機或共用資料庫一律遮罩。只處理「輸入」，任何執行結果都不保存。
//
// 規則：
// - 寫入類工具只留檔案路徑，不存內容；含 apply_patch 內容的呼叫只留被變更的路徑。
// - 瀏覽器／操作畫面類工具完全不存輸入（網址、表單文字）。
// - 其他工具移除名稱代表「檔案內容」的欄位；指令中的 heredoc／here-string 內文一併移除。
//
// 已知限制（盡力而為）：以其他寫法嵌在指令裡的檔案內容（例如 echo、python -c）無法辨識；
// 遮罩只能擋下已知樣式，不保證指令中沒有任何密碼、Token 或客戶資料。

import { patchFilePaths } from '../sources/file-path'
import { COMMAND_TOOLS } from '../sources/action-kind'
import { maskText } from './mask'

export const TOOL_INPUT_LIMIT = 2000

const REMOVED = '[內容已移除]'

const WRITE_TOOL = /write|edit|replace|patch|create_?file|insert_|append/i
const BROWSER_TOOL = /browser|playwright|puppeteer|chrome|computer|webpage|screenshot|navigate/i
const CONTENT_KEY = /^(file_?)?contents?$|^code(_?content)?$|^(new|old)_?(str|string|source|text)$|^file_text$|patch|^diff$|^replacement|^target_?content$|base64|^edits$/i
/** 只是工具的畫面說明文字 */
const NOISE_KEY = /^tool(Action|Summary)$/
const PATH_KEY = /^(file_?path|notebook_?path|path|target_?file|absolute_?path)$/i
const SECRET_KEY = /passw|passphrase|pwd$|secret|api[_-]?key|access[_-]?key|token$|authorization|cookie|credential|密碼|金鑰/i

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)

/** 指令中常見、但一般文字遮罩涵蓋不到的帶密寫法 */
const CLI_SECRETS: [RegExp, string][] = [
  [/(--?(?:password|passwd|pwd|token|secret|api[-_]?key|access[-_]?key|client[-_]?secret)(?:\s+|=))("[^"\n]*"|'[^'\n]*'|[^\s;|&"']+)/gi, '$1[已遮罩:金鑰]'],
  [/(\bcurl\b[^\n|;&]*?\s(?:-u|--user)(?:\s+|=)?["']?[^\s:"']+:)([^\s"']+)/gi, '$1[已遮罩:密碼]'],
  [/(\bsshpass\s+-p\s*)("[^"\n]*"|'[^'\n]*'|\S+)/gi, '$1[已遮罩:密碼]'],
  [/(\b(?:mysql|mysqldump|mariadb)\b[^\n|;&]*?\s-p)([^\s-]\S*)/gi, '$1[已遮罩:密碼]'],
  [/(\bBasic\s+)[A-Za-z0-9+/=]{12,}/g, '$1[已遮罩:金鑰]'],
  [/(ConvertTo-SecureString\s+(?:-String\s+)?)("[^"\n]*"|'[^'\n]*')/gi, '$1[已遮罩:密碼]']
]

export function maskCommandText(text: string): string {
  let s = text
  for (const [re, to] of CLI_SECRETS) s = s.replace(re, to)
  return maskText(s)
}

/** heredoc 與 PowerShell here-string 的內文通常是要寫入檔案的內容 */
export function stripInlineContent(text: string): string {
  return text
    .replace(/(<<-?[ \t]*\\?(["']?)([A-Za-z_]\w*)\2[^\n]*\n)[\s\S]*?(\n[ \t]*\3(?![\w])|$)/g, `$1${REMOVED}$4`)
    .replace(/@(["'])[ \t]*\r?\n[\s\S]*?(\r?\n\1@|$)/g, `@$1\n${REMOVED}$2`)
}

function patchSummary(text: string): string {
  // patch 可能以字面 \n 嵌在腳本字串裡
  const paths = patchFilePaths(text.replace(/\\r\\n|\\n/g, '\n'))
  return paths.length > 0 ? JSON.stringify({ apply_patch: paths }) : REMOVED
}

function cleanString(s: string): string {
  return s.includes('*** Begin Patch') ? patchSummary(s) : stripInlineContent(s)
}

/** 移除內容並逐值遮罩（在序列化之前遮罩，避免跳脫字元讓樣式比對失敗） */
function clean(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return maskCommandText(cleanString(v))
  if (depth > 6) return REMOVED
  if (Array.isArray(v)) return v.map((x) => clean(x, depth + 1))
  if (!isObject(v)) return v
  const out: Json = {}
  for (const [k, x] of Object.entries(v)) {
    if (NOISE_KEY.test(k)) continue
    if (CONTENT_KEY.test(k)) out[k] = REMOVED
    else if (SECRET_KEY.test(k) && x !== null && x !== '') out[k] = '[已遮罩:金鑰]'
    else out[maskText(k)] = clean(x, depth + 1)
  }
  return out
}

/** function_call 的參數常是 JSON 字串 */
function parsed(args: unknown): unknown {
  if (typeof args !== 'string') return args
  const t = args.trim()
  if (!t.startsWith('{') && !t.startsWith('[')) return args
  try {
    return JSON.parse(t)
  } catch {
    return args
  }
}

function pathsOnly(args: unknown): string | undefined {
  if (typeof args === 'string') return args.includes('*** Begin Patch') ? patchSummary(args) : undefined
  if (!isObject(args)) return undefined
  const out: Json = {}
  for (const [k, v] of Object.entries(args)) if (PATH_KEY.test(k) && typeof v === 'string' && v) out[k] = v
  if (Object.keys(out).length > 0) return JSON.stringify(clean(out))
  // 沒有路徑欄位時（apply_patch 包在參數裡），路徑取自 patch 標頭
  const patch = Object.values(args).find((v): v is string => typeof v === 'string' && v.includes('*** Begin Patch'))
  return patch ? patchSummary(patch) : undefined
}

function isBrowserCall(name: string, args: unknown): boolean {
  if (BROWSER_TOOL.test(name)) return true
  // 透過通用 MCP 工具呼叫瀏覽器（例如 Antigravity 的 call_mcp_tool）
  return isObject(args) && ['ServerName', 'ToolName', 'server', 'tool'].some((k) => typeof args[k] === 'string' && BROWSER_TOOL.test(args[k] as string))
}

const COMMAND_KEYS = ['command', 'cmd', 'CommandLine']

function render(name: string, args: unknown): string | undefined {
  if (WRITE_TOOL.test(name)) return pathsOnly(args)
  if (typeof args === 'string') return maskCommandText(cleanString(args))
  if (!isObject(args) && !Array.isArray(args)) return undefined
  if (COMMAND_TOOLS.has(name) && isObject(args)) {
    const key = COMMAND_KEYS.find((k) => args[k] !== undefined)
    const c = key ? args[key] : undefined
    const command = Array.isArray(c) ? c.map(String).join(' ') : typeof c === 'string' ? c : undefined
    if (command !== undefined) return maskCommandText(cleanString(command))
  }
  const value = clean(args)
  if (isObject(value) && Object.keys(value).length === 0) return undefined
  return JSON.stringify(value)
}

/** 依字元數（與 PostgreSQL length 一致）截斷 */
function limit(s: string): string {
  if (s.length <= TOOL_INPUT_LIMIT) return s
  const chars = Array.from(s)
  return chars.length <= TOOL_INPUT_LIMIT ? s : chars.slice(0, TOOL_INPUT_LIMIT - 1).join('') + '…'
}

/** 已處理過的指令文字在寫往另一個資料庫前再遮罩一次（遮罩可重複套用）並限長 */
export function maskStoredInput(text: string): string {
  return limit(maskCommandText(text))
}

/**
 * 可寫入資料庫的指令／參數文字；沒有可保存的內容時回傳 undefined。
 * @param args 來源提供的原始工具參數（物件或字串）
 */
export function toolInputText(name: string, args: unknown): string | undefined {
  const value = parsed(args)
  if (value === undefined || value === null || value === '') return undefined
  if (isBrowserCall(name, value)) return undefined
  const text = render(name, value)?.replace(/\u0000/g, '').trim()
  if (!text) return undefined
  return limit(maskText(text))
}
