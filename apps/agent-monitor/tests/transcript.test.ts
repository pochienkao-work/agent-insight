import { describe, expect, it } from 'vitest'
import { parseLine, type AssistantFragment, type PromptEvent } from '../src/main/parser/transcript'

// 以下全為自製假資料，不含任何真實對話內容
const S = 'sess-0001'
const line = (o: object) => JSON.stringify(o)

const assistant = (over: Record<string, unknown> = {}, content: unknown[] = [{ type: 'text', text: '回答 A' }]) =>
  line({
    type: 'assistant',
    sessionId: S,
    uuid: 'line-1',
    timestamp: '2026-01-02T03:04:05.678Z',
    cwd: 'C:\\work\\demo',
    requestId: 'req-1',
    isSidechain: false,
    message: {
      id: 'msg-1',
      role: 'assistant',
      model: 'claude-test-1',
      content,
      usage: { input_tokens: 3, output_tokens: 7, cache_creation_input_tokens: 11, cache_read_input_tokens: 13 }
    },
    ...over
  })

describe('parseLine - assistant', () => {
  it('解析 usage、模型、文字與 SKILL 歸屬', () => {
    const r = parseLine(assistant({ attributionSkill: 'demo-skill' })) as AssistantFragment
    expect(r.kind).toBe('assistant')
    expect(r.messageId).toBe('msg-1')
    expect(r.model).toBe('claude-test-1')
    expect(r.skill).toBe('demo-skill')
    expect(r.text).toBe('回答 A')
    expect(r.usage).toEqual({ inputTokens: 3, outputTokens: 7, cacheCreationTokens: 11, cacheReadTokens: 13 })
    expect(r.sidechain).toBe(false)
  })

  it('同一則訊息被拆成多行時，各行都帶相同 messageId 與 usage（供寫入端去重）', () => {
    const a = parseLine(assistant({ uuid: 'line-1' })) as AssistantFragment
    const b = parseLine(assistant({ uuid: 'line-2' }, [{ type: 'text', text: '回答 B' }])) as AssistantFragment
    expect(a.messageId).toBe(b.messageId)
    expect(a.usage).toEqual(b.usage)
    expect(a.lineUuid).not.toBe(b.lineUuid)
  })

  it('不收錄 thinking 內容，只收 text', () => {
    const r = parseLine(
      assistant({}, [
        { type: 'thinking', thinking: '內部推理' },
        { type: 'text', text: '可見回答' }
      ])
    ) as AssistantFragment
    expect(r.text).toBe('可見回答')
  })

  it('SKILL 工具記錄 skillName；檔案變更工具記錄 filePath；原始參數只放在 input', () => {
    const r = parseLine(
      assistant({}, [
        { type: 'tool_use', id: 't1', name: 'Skill', input: { skill: 'demo-skill' } },
        { type: 'tool_use', id: 't2', name: 'Write', input: { file_path: 'C:\\work\\a.txt', content: '機密內容' } },
        { type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: 'C:\\work\\b.txt', old_string: 'x', new_string: 'y' } },
        { type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'echo hi' } }
      ])
    ) as AssistantFragment
    expect(r.toolCalls.map(({ input: _input, ...rest }) => rest)).toEqual([
      { toolUseId: 't1', name: 'Skill', skillName: 'demo-skill' },
      { toolUseId: 't2', name: 'Write', filePath: 'C:\\work\\a.txt' },
      { toolUseId: 't3', name: 'Edit', filePath: 'C:\\work\\b.txt' },
      { toolUseId: 't4', name: 'Bash' }
    ])
  })

  it('subagent（isSidechain）訊息會被標記', () => {
    const r = parseLine(assistant({ isSidechain: true })) as AssistantFragment
    expect(r.sidechain).toBe(true)
  })

  it('缺少 message.id 或 timestamp 時略過', () => {
    expect(parseLine(assistant({ timestamp: undefined })).kind).toBe('ignored')
    const noId = JSON.parse(assistant())
    delete noId.message.id
    expect(parseLine(JSON.stringify(noId)).kind).toBe('ignored')
  })

  it('usage 欄位缺漏或非數字時以 0 計', () => {
    const o = JSON.parse(assistant())
    o.message.usage = { input_tokens: 'x', output_tokens: 5 }
    const r = parseLine(JSON.stringify(o)) as AssistantFragment
    expect(r.usage).toEqual({ inputTokens: 0, outputTokens: 5, cacheCreationTokens: 0, cacheReadTokens: 0 })
  })
})

describe('parseLine - user', () => {
  const user = (content: unknown, over: Record<string, unknown> = {}) =>
    line({
      type: 'user',
      sessionId: S,
      uuid: 'u-1',
      timestamp: '2026-01-02T03:04:00.000Z',
      cwd: 'C:\\work\\demo',
      isSidechain: false,
      message: { role: 'user', content },
      ...over
    })

  it('字串內容視為使用者提問', () => {
    const r = parseLine(user('請幫我統計用量')) as PromptEvent
    expect(r.kind).toBe('prompt')
    expect(r.text).toBe('請幫我統計用量')
  })

  it('text 區塊視為使用者提問', () => {
    const r = parseLine(user([{ type: 'text', text: '第二種格式' }])) as PromptEvent
    expect(r.kind).toBe('prompt')
    expect(r.text).toBe('第二種格式')
  })

  it('tool_result 不是使用者提問', () => {
    expect(parseLine(user([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }])).kind).toBe('ignored')
  })

  it('isMeta 與系統產生文字不是使用者提問', () => {
    expect(parseLine(user('meta 內容', { isMeta: true })).kind).toBe('ignored')
    expect(parseLine(user('<local-command-stdout>x</local-command-stdout>')).kind).toBe('ignored')
    expect(parseLine(user('<system-reminder>x</system-reminder>')).kind).toBe('ignored')
  })

  it('辨識斜線指令名稱', () => {
    const r = parseLine(
      user('<command-message>demo</command-message>\n<command-name>/demo</command-name>\n<command-args>x</command-args>')
    ) as PromptEvent
    expect(r.command).toBe('demo')
  })

  it('空白內容略過', () => {
    expect(parseLine(user('   ')).kind).toBe('ignored')
  })
})

describe('parseLine - 其他', () => {
  it('解析 AI 標題與自訂標題', () => {
    expect(parseLine(line({ type: 'ai-title', sessionId: S, aiTitle: '標題甲' }))).toEqual({
      kind: 'title', sessionId: S, title: '標題甲', origin: 'ai'
    })
    expect(parseLine(line({ type: 'custom-title', sessionId: S, customTitle: '標題乙' }))).toEqual({
      kind: 'title', sessionId: S, title: '標題乙', origin: 'custom'
    })
  })

  it('損毀的 JSON 回傳 invalid，不丟例外', () => {
    expect(parseLine('{"type":"assistant"').kind).toBe('invalid')
    expect(parseLine('123').kind).toBe('invalid')
    expect(parseLine('[]').kind).toBe('invalid')
  })

  it('空行與未知類型略過', () => {
    expect(parseLine('').kind).toBe('ignored')
    expect(parseLine('   ').kind).toBe('ignored')
    expect(parseLine(line({ type: 'queue-operation' })).kind).toBe('ignored')
  })
})
