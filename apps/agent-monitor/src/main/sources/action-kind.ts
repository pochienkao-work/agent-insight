// 工具呼叫的「動作分類」：從指令文字判斷是否為測試／型別檢查與 lint／建置／commit。
// 這裡只產生分類（tool_call.action_kind）；指令文字另經 privacy/tool-input.ts 遮罩限長後保存。**不保存執行結果**，因此只能說「有執行測試的指令」，
// 無法判定測試是否通過（feasibility-matrix D5）。分類是關鍵字啟發式，會有誤判（例如指令只是在印出含 pytest 字樣的文字），
// 所以只可作為行為證據之一，不可單獨當成結論。
//
// 為降低誤判：含有 patch 內容（`*** Begin Patch`）的呼叫不分類——那是在改檔，檔案內容裡的字樣不是在執行指令。

export type ActionKind = 'test' | 'lint' | 'build' | 'commit'
export const ACTION_KINDS: readonly ActionKind[] = ['test', 'lint', 'build', 'commit']

// 指令邊界：行首、空白、; & | ( " ' ` 之後
const B = String.raw`(?:^|[\s;&|("'\x60])`
const re = (p: string) => new RegExp(`${B}(?:${p})(?![\\w-])`, 'i')

const TEST = [
  re(String.raw`(?:pytest|py\.test|vitest|jest|mocha|phpunit|rspec|ctest)`),
  re(String.raw`(?:npx\s+)?playwright\s+test`),
  re(String.raw`cypress\s+run`),
  re(String.raw`(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|test:[\w:-]+)`),
  re(String.raw`(?:dotnet|go|cargo|mvn|gradle|gradlew|swift)\s+test`),
  re(String.raw`(?:python3?|py)\s+-m\s+(?:pytest|unittest)`)
]
const LINT = [
  re(String.raw`(?:eslint|ruff|flake8|pylint|mypy|pyright|stylelint|golangci-lint|clippy|vue-tsc)`),
  re(String.raw`prettier\s+(?:--check|-c)`),
  re(String.raw`tsc\s+(?:[\w.=/-]+\s+)*--noEmit`),
  re(String.raw`(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:lint|typecheck|type-check)`),
  re(String.raw`cargo\s+clippy`)
]
const BUILD = [
  re(String.raw`(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build`),
  re(String.raw`vite\s+build`),
  re(String.raw`(?:webpack|rollup|esbuild|msbuild|tsc)`),
  re(String.raw`(?:dotnet|cargo|go|gradle|gradlew)\s+build`),
  re(String.raw`mvn\s+(?:\S+\s+)*(?:package|compile|install)`),
  re(String.raw`docker\s+(?:compose\s+)?build`)
]
const COMMIT = [re(String.raw`git\s+(?:-C\s+\S+\s+)?commit`)]

/** 依優先序 test > lint > build > commit 回傳第一個符合的分類（一個指令串只記一種） */
export function classifyCommand(text: string | undefined): ActionKind | undefined {
  if (!text || text.includes('*** Begin Patch')) return undefined
  if (TEST.some((r) => r.test(text))) return 'test'
  if (LINT.some((r) => r.test(text))) return 'lint'
  if (BUILD.some((r) => r.test(text))) return 'build'
  if (COMMIT.some((r) => r.test(text))) return 'commit'
  return undefined
}

/** 這些工具名稱是「執行指令」類；其他工具（讀檔、編輯、搜尋）一律不分類 */
export const COMMAND_TOOLS = new Set([
  'Bash', 'PowerShell', // Claude Code
  'shell_command', 'exec_command', 'shell', 'exec', // Codex
  'run_command', // Antigravity（args.CommandLine）
  'run_shell_command' // Gemini CLI（args.command；未用本機樣本驗證）
])

/** 取出指令文字：Claude input.command、Antigravity args.CommandLine、Gemini args.command；其餘原樣字串化 */
export function commandTextOf(args: unknown): string {
  if (typeof args === 'string') return args
  if (args && typeof args === 'object') {
    const o = args as Record<string, unknown>
    const c = o.command ?? o.cmd ?? o.CommandLine
    if (typeof c === 'string') return c
    if (Array.isArray(c)) return c.map(String).join(' ')
  }
  try {
    return JSON.stringify(args ?? '')
  } catch {
    return ''
  }
}

/** 工具名稱屬於「執行指令」類時，分類其指令；否則 undefined */
export function actionKindOf(toolName: string, args: unknown): ActionKind | undefined {
  return COMMAND_TOOLS.has(toolName) ? classifyCommand(commandTextOf(args)) : undefined
}
