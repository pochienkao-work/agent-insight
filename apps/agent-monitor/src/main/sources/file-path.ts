// 從非 Claude 來源的工具呼叫參數取出「被變更的檔案路徑」，供 tool_call.file_path 使用。
// 只取路徑，不保存 patch／程式碼內容（與 001_init.sql「不保存工具輸入內容」一致）。
//
// 驗證狀態：
//   - Antigravity：write_to_file／replace_file_content／multi_replace_file_content 的 args 皆有 TargetFile（本機 140 個對話實測，約 880 次呼叫）。
//   - Codex：apply_patch 採 Codex 公開的 patch 格式（`*** Begin Patch` … `*** Update File: <path>`）。
//     已用本機 ~/.codex/sessions（96 檔，含 .zst）驗證：1063 筆 apply_patch（custom_tool_call）與 204 筆 exec 包裝
//     （patch 以 JS 字串內嵌、換行為字面 \n）共 1267 筆全部能取出路徑；解析器對無法辨識的輸入一律回傳 undefined（不猜測）。
//     已知限制：一個 patch 改多個檔案時只記第一個。

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File:[ \t]*(.+?)[ \t]*$/gm

/** patch 文字中所有被變更的檔案路徑（依出現順序、去重） */
export function patchFilePaths(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(PATCH_FILE)) {
    const p = m[1].replace(/^["']|["']$/g, '')
    if (p && !out.includes(p)) out.push(p)
  }
  return out
}

/** 工具參數可能是 JSON 字串（function_call 的 arguments，patch 被跳脫成 "\n"）或原始文字（custom_tool_call 的 input） */
function textsOf(args: string): string[] {
  const texts = [args]
  try {
    const v: unknown = JSON.parse(args)
    const walk = (x: unknown): void => {
      if (typeof x === 'string') texts.push(x)
      else if (Array.isArray(x)) x.forEach(walk)
      else if (x && typeof x === 'object') Object.values(x).forEach(walk)
    }
    walk(v)
  } catch {
    // 不是 JSON：只用原文，另外把字面上的 \n 還原成換行再試一次（例如嵌在腳本字串裡的 patch）
    texts.push(args.replace(/\\r\\n|\\n/g, '\n'))
  }
  return texts
}

/**
 * Codex：apply_patch（或在其他工具內以 `*** Begin Patch` 包裝的 patch）所變更的第一個檔案。
 * 一個 patch 可能改多個檔案，tool_call 只有一個 file_path 欄位，因此只記第一個（已知限制，會低估「變更檔案數」）。
 */
export function codexPatchFilePath(name: string, args: string): string | undefined {
  if (name !== 'apply_patch' && !args.includes('*** Begin Patch')) return undefined
  for (const t of textsOf(args)) {
    const p = patchFilePaths(t)[0]
    if (p) return p
  }
  return undefined
}

/** Antigravity 會變更檔案的工具；路徑在 args.TargetFile，write_file／edit_file 則在 args.Path */
export const ANTIGRAVITY_FILE_TOOLS = new Set(['write_to_file', 'replace_file_content', 'multi_replace_file_content', 'write_file', 'edit_file'])

export function antigravityFilePath(name: string, args: Record<string, unknown> | undefined): string | undefined {
  if (!ANTIGRAVITY_FILE_TOOLS.has(name) || !args) return undefined
  const t = args.TargetFile ?? args.Path
  return typeof t === 'string' && t.length > 0 ? t : undefined
}
