// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import ConversationsView from '../src/views/ConversationsView.vue'
import type { Conversation, SessionItem, ToolCallItem } from '../src/shared/conversation'

const ok = <T>(data: T) => ({ ok: true as const, data })

const session: SessionItem = {
  sessionId: 's1', source: 'codex', title: '修正登入', isSubagent: true, agentName: 'reviewer', parentSessionId: 'p1',
  firstTs: '2026-12-31T00:00:00.000Z', lastTs: '2026-12-31T00:01:00.000Z', projectId: 1, folderKey: 'k', displayPath: 'C:\\work\\demo',
  category: '未分類', categoryConfidence: null, categoryMethod: null, messages: 2, tokens: 0, hasTokens: false, changedFiles: 1
}
const call = (id: string, over: Partial<ToolCallItem> = {}): ToolCallItem => ({
  toolUseId: id, name: 'apply_patch', filePath: 'src/a.rs', skillName: null, actionKind: null, input: '參數內容',
  hasResult: 1, result: '結果內容', truncated: 1, isError: 0, ...over
})
const conversation = (keep: boolean): Conversation => ({
  keepToolResults: keep, keepThinking: keep, session, parent: { sessionId: 'p1', title: '主線', agentName: null }, children: [],
  files: [{ filePath: 'src/a.rs', tools: 'apply_patch', changes: 1, firstTs: session.firstTs!, lastTs: session.lastTs! }],
  messages: [
    { messageId: 1, role: 'user', ts: session.firstTs!, model: null, skill: null, command: null, sidechain: true, thinkingState: null, text: '請修正', toolCalls: [], thinking: [] },
    {
      messageId: 2, role: 'assistant', ts: session.lastTs!, model: 'm', skill: null, command: null, sidechain: true, thinkingState: 'not_provided', text: '好的',
      toolCalls: [call('t1'), call('t2', { hasResult: 0, result: null, truncated: null })], thinking: []
    }
  ]
})

async function open(keep: boolean, data: Conversation = conversation(keep)) {
  const listSessions = vi.fn(async () => ok([session]))
  const setCategory = vi.fn(async () => ok(null))
  window.api = {
    onDataChanged: vi.fn(() => () => {}),
    onGate: vi.fn(() => () => {}),
    listProjects: vi.fn(async () => ok([{ projectId: 1, source: 'codex', folderKey: 'k', displayPath: 'C:\\work\\demo', sessions: 1, lastTs: session.lastTs }])),
    listSessions,
    setCategory,
    getConversation: vi.fn(async () => ok(data))
  } as never
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/conversations', component: ConversationsView }] })
  await router.push('/conversations?session=s1')
  const w = mount(ConversationsView, { global: { plugins: [router] } })
  await flushPromises()
  return { w, listSessions, setCategory }
}

describe('合併對話紀錄', () => {
  it('提問與回覆展開、工具與結果預設收合，可逐筆與一鍵展開', async () => {
    const { w } = await open(true)
    expect(w.findAll('[data-testid="msg-text"]').map((n) => n.text())).toEqual(['請修正', '好的'])
    expect(w.findAll('[data-testid="tool-toggle"]')).toHaveLength(2)
    expect(w.find('[data-testid="tool-input"]').exists()).toBe(false)
    expect(w.text()).not.toContain('結果內容')

    await w.find('[data-testid="tool-toggle"]').trigger('click')
    expect(w.findAll('[data-testid="tool-input"]')).toHaveLength(1)
    expect(w.find('[data-testid="tool-result"]').exists()).toBe(false)

    await w.find('[data-testid="toggle-all"]').trigger('click')
    expect(w.findAll('[data-testid="tool-result"]').map((n) => n.text())).toEqual(['結果內容', 'No data: recorded before saving was enabled, or the source did not provide a result.'])
    expect(w.find('[data-testid="truncated"]').text()).toBe('Truncated')
    await w.find('[data-testid="toggle-all"]').trigger('click')
    expect(w.find('[data-testid="tool-input"]').exists()).toBe(false)
    w.unmount()
  })

  it('未開啟保存時說明未保存；thinking 未提供顯示無資料；標示 sidechain 與主對話、變更檔案', async () => {
    const { w } = await open(false)
    await w.find('[data-testid="tool-toggle"]').trigger('click')
    await w.findAll('[data-testid="result-toggle"]')[0].trigger('click')
    await w.findAll('[data-testid="tool-toggle"]')[1].trigger('click')
    await w.findAll('[data-testid="result-toggle"]')[1].trigger('click')
    expect(w.text()).toContain('Not saved: "Save tool results" is turned off.')
    expect(w.find('[data-testid="thinking-none"]').text()).toContain('no data')
    expect(w.find('[data-testid="subagent-info"]').text()).toContain('sidechain')
    expect(w.find('[data-testid="parent-link"]').text()).toContain('主線')
    expect(w.find('[data-testid="files-card"]').text()).toContain('a.rs')
    expect(w.text()).toContain('No token data')
    w.unmount()
  })

  it('內容已過期清除時不顯示「已截斷」', async () => {
    const data = conversation(true)
    data.messages[1].toolCalls = [call('t1', { result: null, truncated: 1 })]
    data.messages[1].thinking = [{ content: null, truncated: 1 }] as never
    const { w } = await open(true, data)
    await w.find('[data-testid="toggle-all"]').trigger('click')
    expect(w.text()).toContain('content removed')
    expect(w.find('[data-testid="truncated"]').exists()).toBe(false)
    w.unmount()
  })

  it('可手動修正任務類別', async () => {
    const { w, setCategory } = await open(true)
    expect(w.find('[data-testid="category"]').text()).toContain('Rules could not classify')
    await w.find('[data-testid="category-select"]').setValue('Testing')
    await flushPromises()
    expect(setCategory).toHaveBeenCalledWith('s1', 'Testing')
    w.unmount()
  })

  it('依專案分組，篩選條件傳給查詢', async () => {
    const { w, listSessions } = await open(true)
    expect(w.find('[data-testid="project-group"] h3').text()).toContain('demo')
    await w.find('[data-testid="category-filter"]').setValue('Coding')
    await w.find('[data-testid="project-filter"]').setValue(1)
    await w.find('[data-testid="search-input"]').setValue(' 登入 ')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(listSessions).toHaveBeenLastCalledWith(expect.objectContaining({ q: '登入', category: 'Coding', projectId: 1, range: 'all' }))
    w.unmount()
  })
})
