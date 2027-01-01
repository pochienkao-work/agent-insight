import { describe, expect, it } from 'vitest'
import { antigravityFilePath, codexPatchFilePath, patchFilePaths } from '../src/main/sources/file-path'
import { parseCodexFile } from '../src/main/sources/codex'
import { parseAntigravityFile } from '../src/main/sources/antigravity'
import type { AssistantFragment } from '../src/main/parser/transcript'

// 假資料：patch 格式依 Codex 公開慣例自製；本機 rollout 無 apply_patch 樣本，故為『格式推測』的單元測試。
const PATCH = '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** Add File: docs/b.md\n+x\n*** Delete File: old.txt\n*** End Patch'
const WIN_FILE = String.raw`C:\work\demo\a.ts`
const WIN_TARGET = String.raw`c:\w\n.ts`
const AG_LOG = String.raw`C:\ag\brain\conv-1\.system_generated\logs\transcript_full.jsonl`

describe('patchFilePaths／codexPatchFilePath', () => {
  it('依序取出 Add／Update／Delete 的檔案並去重', () => {
    expect(patchFilePaths(PATCH)).toEqual(['src/a.ts', 'docs/b.md', 'old.txt'])
    expect(patchFilePaths(PATCH + '\n*** Update File: src/a.ts')).toHaveLength(3)
  })

  it('custom_tool_call 的原始 patch 文字：取第一個檔案', () => {
    expect(codexPatchFilePath('apply_patch', PATCH)).toBe('src/a.ts')
  })

  it('function_call 的 JSON arguments（patch 被跳脫成 \\n）也能取出，Windows 路徑保持原樣', () => {
    const args = JSON.stringify({ input: `*** Begin Patch\n*** Update File: ${WIN_FILE}\n@@\n-a\n+b\n*** End Patch` })
    expect(args).toContain(String.raw`C:\\work\\demo\\a.ts`) // 確認真的被 JSON 跳脫過
    expect(codexPatchFilePath('apply_patch', args)).toBe(WIN_FILE)
  })

  it('shell 包裝的 apply_patch（內容含 *** Begin Patch）也能辨識；沒有 patch 標記的工具不猜', () => {
    const wrapped = JSON.stringify({ command: `apply_patch <<'EOF'\n${PATCH}\nEOF` })
    expect(codexPatchFilePath('shell_command', wrapped)).toBe('src/a.ts')
    // exec 包裝：patch 以 JS 字串內嵌，換行為字面上的 \n（實測 204 筆）
    const js = String.raw`const patch = "*** Begin Patch\n*** Update File: src/js.ts\n@@\n-a\n+b\n*** End Patch"; await tools.apply_patch(patch)`
    expect(codexPatchFilePath('exec', js)).toBe('src/js.ts')
    expect(codexPatchFilePath('shell_command', '{"command":"ls -la"}')).toBeUndefined()
    expect(codexPatchFilePath('apply_patch', '')).toBeUndefined()
    expect(codexPatchFilePath('apply_patch', 'not a patch')).toBeUndefined()
  })
})

describe('antigravityFilePath', () => {
  it('寫入類工具取 TargetFile；其他工具與缺欄位回傳 undefined', () => {
    for (const n of ['write_to_file', 'replace_file_content', 'multi_replace_file_content']) {
      expect(antigravityFilePath(n, { TargetFile: WIN_TARGET })).toBe(WIN_TARGET)
    }
    expect(antigravityFilePath('view_file', { TargetFile: WIN_TARGET, AbsolutePath: WIN_TARGET })).toBeUndefined()
    expect(antigravityFilePath('write_to_file', {})).toBeUndefined()
    expect(antigravityFilePath('write_to_file', undefined)).toBeUndefined()
    expect(antigravityFilePath('write_to_file', { TargetFile: 123 })).toBeUndefined()
  })
})

describe('整合進各來源解析器', () => {
  it('Codex：apply_patch 的呼叫帶 filePath，其他呼叫沒有', () => {
    const L = (type: string, payload: object, n: number) => JSON.stringify({ ordinal: n, timestamp: '2026-03-01T10:00:00.000Z', type, payload }) + '\n'
    const text =
      L('session_meta', { id: 'r1', session_id: 'r1', cwd: 'C:/w' }, 0) + L('turn_context', { model: 'm', cwd: 'C:/w' }, 1) +
      L('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }, 2) +
      L('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c1', input: PATCH }, 3) +
      L('response_item', { type: 'function_call', name: 'shell_command', call_id: 'c2', arguments: '{"command":"ls"}' }, 4) +
      L('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 1, output_tokens: 1 }, total_token_usage: { total_tokens: 2 } } }, 5)
    const f = parseCodexFile(Buffer.from(text), { filePath: 'x', groupKey: '', subagent: false, size: 0, mtimeMs: 0 }, 0).events.filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(f[0].toolCalls.map((t) => t.filePath)).toEqual(['src/a.ts', undefined])
  })

  it('Antigravity：寫入類工具帶 filePath', () => {
    const step =
      JSON.stringify({
        step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-08-28T09:26:51Z', status: 'DONE', source: 'MODEL',
        tool_calls: [{ name: 'write_to_file', args: { TargetFile: WIN_TARGET, CodeContent: 'x' } }, { name: 'view_file', args: { AbsolutePath: WIN_TARGET } }]
      }) + '\n'
    const file = { filePath: AG_LOG, groupKey: '', subagent: false, size: 0, mtimeMs: 0 }
    const a = parseAntigravityFile(Buffer.from(step), file, 0).events.filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(a[0].toolCalls.map((t) => t.filePath)).toEqual([WIN_TARGET, undefined])
  })
})

describe('Codex 用量對帳（內部一致性）', () => {
  const L = (type: string, payload: object, n: number) => JSON.stringify({ ordinal: n, timestamp: '2026-03-01T10:00:00.000Z', type, payload }) + '\n'
  const tok = (inp: number, out: number, total: number, n: number) =>
    L('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: inp, cached_input_tokens: 0, output_tokens: out }, total_token_usage: { total_tokens: total } } }, n)
  const head = L('session_meta', { id: 'r1', session_id: 'r1', cwd: 'C:/w' }, 0) + L('turn_context', { model: 'm', cwd: 'C:/w' }, 1)

  it('重複的累計值不重複計入，合計與 rollout 回報一致', async () => {
    const { reconcileCodexRollout } = await import('../src/main/sources/codex')
    const text = head + tok(100, 10, 110, 2) + tok(100, 10, 110, 3) + tok(50, 5, 165, 4)
    expect(reconcileCodexRollout(Buffer.from(text))).toEqual({ reported: 165, recorded: 165, diff: 0, calls: 2 })
  })

  it('累計值與逐次用量對不起來時回報差異（例如漏記）', async () => {
    const { reconcileCodexRollout } = await import('../src/main/sources/codex')
    const text = head + tok(100, 10, 110, 2) + tok(50, 5, 200, 3)
    const r = reconcileCodexRollout(Buffer.from(text))
    expect(r.reported).toBe(200)
    expect(r.diff).toBe(165 - 200)
  })

  it('累計值中途重置（接續／分支 session）時，重置前的最後值併入回報，不誤判為多記', async () => {
    const { reconcileCodexRollout } = await import('../src/main/sources/codex')
    const text = head + tok(100, 10, 110, 2) + tok(50, 5, 165, 3) + tok(20, 2, 22, 4) + tok(10, 1, 33, 5)
    expect(reconcileCodexRollout(Buffer.from(text))).toEqual({ reported: 198, recorded: 198, diff: 0, calls: 4 })
  })
})

describe('estimateTokens（chars_v1）', () => {
  it('英數約 4 字元／token、CJK 約 1.5 字元／token；空字串為 0', async () => {
    const { estimateTokens } = await import('../src/main/queries/stats')
    expect(estimateTokens(0, 0)).toBe(0)
    expect(estimateTokens(400, 400)).toBe(100) // 純 ASCII
    expect(estimateTokens(30, 90)).toBe(20) // 30 個中文字（每字 3 位元組）
    expect(estimateTokens(4 + 3, 4 + 9)).toBe(3) // 4 個 ASCII + 3 個中文字 = 1 + 2
    expect(estimateTokens(10, 5)).toBeGreaterThan(0) // 位元組比字元少（不合理輸入）也不得出現負數或 NaN
  })
})
