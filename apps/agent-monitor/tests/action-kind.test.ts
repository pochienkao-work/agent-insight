import { describe, expect, it } from 'vitest'
import { actionKindOf, classifyCommand } from '../src/main/sources/action-kind'
import { parseCodexFile } from '../src/main/sources/codex'
import { parseAntigravityFile } from '../src/main/sources/antigravity'
import { parseLine } from '../src/main/parser/transcript'
import type { AssistantFragment } from '../src/main/parser/transcript'

describe('classifyCommand', () => {
  it.each([
    ['pytest -q tests/test_a.py', 'test'],
    ['.venv/Scripts/python -m pytest -x', 'test'],
    ['npx vitest run', 'test'],
    ['npm test', 'test'],
    ['pnpm run test:unit', 'test'],
    ['dotnet test ./src', 'test'],
    ['go test ./...', 'test'],
    ['cd app && npm run test && git commit -m x', 'test'], // 一個指令串只記一種，test 優先
    ['npx vue-tsc --noEmit', 'lint'],
    ['tsc --noEmit -p tsconfig.node.json', 'lint'],
    ['eslint src', 'lint'],
    ['ruff check .', 'lint'],
    ['npm run build', 'build'],
    ['vite build', 'build'],
    ['tsc -p tsconfig.json', 'build'],
    ['docker build -t x .', 'build'],
    ['git commit -m "msg"', 'commit'],
    ['git -C repo commit -am msg', 'commit']
  ])('%s → %s', (cmd, kind) => {
    expect(classifyCommand(cmd)).toBe(kind)
  })

  it.each([
    'ls -la', 'git status', 'git diff', 'cat README.md', 'vite', 'echo make sure', 'npm install', 'python script.py', '', undefined
  ])('不分類：%s', (cmd) => {
    expect(classifyCommand(cmd as string | undefined)).toBeUndefined()
  })

  it('已知誤判（啟發式）：指令中以引號包住的測試工具名稱仍會被判為 test，因此只能作為證據之一、不可單獨下結論', () => {
    expect(classifyCommand('rg "pytest" src')).toBe('test')
  })

  it('含 patch 內容的呼叫不分類（那是在改檔，檔案內容裡的字樣不是在執行指令）', () => {
    expect(classifyCommand('apply_patch <<EOF\n*** Begin Patch\n*** Update File: a.md\n+run pytest here\n*** End Patch\nEOF')).toBeUndefined()
  })
})

describe('actionKindOf（只看「執行指令」類工具）', () => {
  it('依工具取指令欄位：Bash.command、run_command.CommandLine、run_shell_command.command', () => {
    expect(actionKindOf('Bash', { command: 'pytest' })).toBe('test')
    expect(actionKindOf('PowerShell', { command: 'npm run build' })).toBe('build')
    expect(actionKindOf('run_command', { CommandLine: 'go test ./...' })).toBe('test')
    expect(actionKindOf('run_shell_command', { command: 'eslint .' })).toBe('lint')
    expect(actionKindOf('shell_command', '{"command":["pytest","-q"]}')).toBe('test')
  })
  it('非指令類工具（讀檔、編輯、搜尋）一律不分類，即使內容含關鍵字', () => {
    expect(actionKindOf('Edit', { file_path: 'a.py', new_string: 'pytest' })).toBeUndefined()
    expect(actionKindOf('view_file', { AbsolutePath: 'tests/pytest.ini' })).toBeUndefined()
    expect(actionKindOf('write_to_file', { CodeContent: 'npm test' })).toBeUndefined()
  })
})

describe('整合進各來源解析器（分類與原始參數分開；寫入前處理見 tool-input.test.ts）', () => {
  it('Claude：Bash 的 tool_use', () => {
    const line = JSON.stringify({
      type: 'assistant', sessionId: 's', uuid: 'u1', timestamp: '2026-03-01T10:00:00.000Z',
      message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npx vitest run' } }, { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'ls' } }] }
    })
    const r = parseLine(line)
    expect(r.kind).toBe('assistant')
    const f = r as AssistantFragment
    expect(f.toolCalls.map((t) => t.actionKind)).toEqual(['test', undefined])
    expect(JSON.stringify(f.toolCalls.map(({ input: _input, ...rest }) => rest))).not.toContain('vitest') // 指令只在 input
  })

  it('Codex：shell_command 的 arguments', () => {
    const L = (type: string, payload: object, n: number) => JSON.stringify({ ordinal: n, timestamp: '2026-03-01T10:00:00.000Z', type, payload }) + '\n'
    const text =
      L('session_meta', { id: 'r1', session_id: 'r1', cwd: 'C:/w' }, 0) + L('turn_context', { model: 'm', cwd: 'C:/w' }, 1) +
      L('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }, 2) +
      L('response_item', { type: 'function_call', name: 'shell_command', call_id: 'c1', arguments: '{"command":"pytest -q"}' }, 3) +
      L('response_item', { type: 'function_call', name: 'shell_command', call_id: 'c2', arguments: '{"command":"git status"}' }, 4) +
      L('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 1, output_tokens: 1 }, total_token_usage: { total_tokens: 2 } } }, 5)
    const f = parseCodexFile(Buffer.from(text), { filePath: 'x', groupKey: '', subagent: false, size: 0, mtimeMs: 0 }, 0).events.filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(f[0].toolCalls.map((t) => t.actionKind)).toEqual(['test', undefined])
  })

  it('Antigravity：run_command 的 CommandLine', () => {
    const step = JSON.stringify({
      step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-08-28T09:26:51Z', status: 'DONE', source: 'MODEL',
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm run build' } }, { name: 'list_dir', args: {} }]
    }) + '\n'
    const file = { filePath: String.raw`C:\ag\brain\conv-1\.system_generated\logs\transcript_full.jsonl`, groupKey: '', subagent: false, size: 0, mtimeMs: 0 }
    const a = parseAntigravityFile(Buffer.from(step), file, 0).events.filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(a[0].toolCalls.map((t) => t.actionKind)).toEqual(['build', undefined])
  })
})
