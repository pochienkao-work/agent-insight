// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import HistoryView from '../src/renderer/views/HistoryView.vue'
import OutputsView from '../src/renderer/views/OutputsView.vue'

const ok = <T,>(data: T) => ({ ok: true as const, data })
const fail = (code: string, message: string) => ({ ok: false as const, error: { code, message } })

const hit = (id: number, role: 'user' | 'assistant', snippet: string, ts = '2026-03-02T04:00:00.000Z') => ({
  messageId: id, role, ts, sessionId: 's1', sessionTitle: '整理用量', projectId: 1, folderKey: 'p-a', displayPath: 'C:\\w\\alpha', snippet
})

const sessionSummary = (over: Record<string, unknown> = {}) => ({
  sessionId: 's1', title: '整理用量', projectId: 1, folderKey: 'p-a', displayPath: 'C:\\w\\alpha',
  firstTs: '2026-03-02T01:00:00.000Z', lastTs: '2026-03-02T04:00:00.000Z', messages: 5, tokens: 1_500_000, changedFiles: 2, ...over
})

let api: Record<string, any>
beforeEach(() => {
  api = { onDbState: vi.fn(() => () => {}) }
  ;(globalThis as any).window.api = api
  ;(Element.prototype as any).scrollIntoView = vi.fn()
})

async function mountAt(comp: any, path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/history', component: comp },
      { path: '/outputs', component: comp },
      { path: '/other', component: { template: '<div/>' } }
    ]
  })
  router.push(path)
  await router.isReady()
  const w = mount(comp, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

describe('提問歷史', () => {
  it('一開始列出最近的訊息；沒有資料時提示可手動匯入', async () => {
    api.searchMessages = vi.fn().mockResolvedValue(ok({ total: 0, hits: [] }))
    const { w } = await mountAt(HistoryView, '/history')
    expect(api.searchMessages).toHaveBeenCalledWith({ q: '', limit: 20, offset: 0, range: 'all' })
    expect(w.get('[data-testid=empty-hint]').text()).toContain('設定')
  })

  it('輸入關鍵字後搜尋，顯示專案、session、時間與標出關鍵字的片段', async () => {
    api.searchMessages = vi.fn().mockImplementation(async (p: any) =>
      ok(p.q ? { total: 2, hits: [hit(1, 'user', '請幫我統計本週用量'), hit(2, 'assistant', '已統計完成，結果如下')] } : { total: 9, hits: [] })
    )
    const { w } = await mountAt(HistoryView, '/history')
    await w.get('[data-testid=search-input]').setValue('統計')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.searchMessages).toHaveBeenLastCalledWith({ q: '統計', limit: 20, offset: 0, range: 'all' })
    expect(w.get('[data-testid=result-count]').text()).toContain('「統計」共 2 則符合')
    const hits = w.findAll('[data-testid=hit]')
    expect(hits.length).toBe(2)
    expect(hits[0].text()).toContain('提問')
    expect(hits[0].text()).toContain('alpha')
    expect(hits[0].text()).toContain('整理用量')
    expect(hits[1].text()).toContain('AI 回應')
    expect(hits[0].find('mark').text()).toBe('統計')
  })

  it('新結果尚未回來時，標題與頁碼仍對應畫面上的舊結果（不會提早顯示新關鍵字）', async () => {
    let release!: (v: unknown) => void
    api.searchMessages = vi
      .fn()
      .mockResolvedValueOnce(ok({ total: 9, hits: [hit(1, 'user', '舊結果')] }))
      .mockImplementationOnce(() => new Promise((r) => (release = r)))
    const { w } = await mountAt(HistoryView, '/history')
    await w.get('[data-testid=search-input]').setValue('統計')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid=result-count]').text()).not.toContain('「統計」')
    expect(w.get('[data-testid=result-count]').text()).toContain('共 9 則')
    release(ok({ total: 1, hits: [hit(2, 'user', '請統計')] }))
    await flushPromises()
    expect(w.get('[data-testid=result-count]').text()).toContain('「統計」共 1 則符合')
  })

  it('對話內容中的 HTML 不會被當成標記執行', async () => {
    api.searchMessages = vi.fn().mockResolvedValue(ok({ total: 1, hits: [hit(1, 'user', '<img src=x onerror=alert(1)> 統計')] }))
    const { w } = await mountAt(HistoryView, '/history')
    await w.get('[data-testid=search-input]').setValue('統計')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.find('.snippet img').exists()).toBe(false)
    expect(w.get('.snippet').text()).toContain('<img src=x onerror=alert(1)>')
  })

  it('沒有符合的內容時顯示說明；清除後回到最近的訊息', async () => {
    api.searchMessages = vi.fn().mockResolvedValue(ok({ total: 0, hits: [] }))
    const { w } = await mountAt(HistoryView, '/history')
    await w.get('[data-testid=search-input]').setValue('找不到的詞')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid=empty-hint]').text()).toContain('沒有符合的內容')
    await w.get('[data-testid=search-clear]').trigger('click')
    await flushPromises()
    expect(api.searchMessages).toHaveBeenLastCalledWith({ q: '', limit: 20, offset: 0, range: 'all' })
  })

  it('分頁：每頁 20 則，換頁時以對應的位移查詢', async () => {
    api.searchMessages = vi.fn().mockResolvedValue(ok({ total: 45, hits: [hit(1, 'user', '統計')] }))
    const { w } = await mountAt(HistoryView, '/history')
    expect(w.text()).toContain('第 1 / 3 頁')
    expect((w.get('[data-testid=prev]').element as HTMLButtonElement).disabled).toBe(true)
    await w.get('[data-testid=next]').trigger('click')
    await flushPromises()
    expect(api.searchMessages).toHaveBeenLastCalledWith({ q: '', limit: 20, offset: 20, range: 'all' })
    await w.get('[data-testid=next]').trigger('click')
    await flushPromises()
    expect(api.searchMessages).toHaveBeenLastCalledWith({ q: '', limit: 20, offset: 40, range: 'all' })
    expect((w.get('[data-testid=next]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('切換期間時以新的範圍重新搜尋並回到第一頁', async () => {
    api.searchMessages = vi.fn().mockResolvedValue(ok({ total: 45, hits: [hit(1, 'user', '統計')] }))
    const { w } = await mountAt(HistoryView, '/history')
    await w.get('[data-testid=next]').trigger('click')
    await flushPromises()
    await w.get('[data-testid=range-7d]').trigger('click')
    await flushPromises()
    expect(api.searchMessages).toHaveBeenLastCalledWith({ q: '', limit: 20, offset: 0, range: '7d' })
  })

  it('點選結果可檢視該 session 的完整提問與回應全文，並連到產出', async () => {
    api.searchMessages = vi.fn().mockResolvedValue(ok({ total: 1, hits: [hit(2, 'assistant', '已統計完成')] }))
    api.getSessionDetail = vi.fn().mockResolvedValue(
      ok({
        session: sessionSummary(),
        messages: [
          { messageId: 1, role: 'user', ts: '2026-03-02T01:00:00.000Z', model: null, skill: null, command: null, sidechain: false, text: '請幫我統計本週用量' },
          { messageId: 2, role: 'assistant', ts: '2026-03-02T01:01:00.000Z', model: 'model-a', skill: 'demo', command: null, sidechain: false, text: '第一段\n第二段完整回應' },
          { messageId: 3, role: 'assistant', ts: '2026-03-02T01:02:00.000Z', model: 'model-a', skill: null, command: null, sidechain: true, text: '' }
        ]
      })
    )
    const { w } = await mountAt(HistoryView, '/history')
    await w.get('[data-testid=hit]').trigger('click')
    await flushPromises()
    expect(api.getSessionDetail).toHaveBeenCalledWith('s1')
    const msgs = w.findAll('[data-testid=detail-msg]')
    expect(msgs.length).toBe(3)
    expect(msgs[1].text()).toContain('第二段完整回應')
    expect(msgs[1].text()).toContain('SKILL：demo')
    expect(msgs[2].text()).toContain('subagent')
    expect(msgs[2].text()).toContain('沒有文字內容')
    expect(w.get('[data-testid=detail]').find('a').attributes('href')).toContain('/outputs?session=s1')
  })

  it('資料庫尚未就緒時顯示提示', async () => {
    api.searchMessages = vi.fn().mockResolvedValue(fail('DB_NOT_READY', '資料庫尚未就緒'))
    const { w } = await mountAt(HistoryView, '/history')
    expect(w.get('[data-testid=load-error]').text()).toContain('資料庫尚未就緒')
  })
})

describe('Session 產出', () => {
  const outputs = {
    session: sessionSummary(),
    files: [
      { filePath: 'C:\\w\\alpha\\src\\app.ts', tools: ['Edit', 'Write'], changes: 3, firstTs: '2026-03-02T01:00:00.000Z', lastTs: '2026-03-02T03:00:00.000Z' },
      { filePath: 'C:\\w\\alpha\\README.md', tools: ['Edit'], changes: 1, firstTs: '2026-03-02T02:00:00.000Z', lastTs: '2026-03-02T02:00:00.000Z' }
    ]
  }

  it('列出 session；沒有選擇時提示先選擇', async () => {
    api.listSessions = vi.fn().mockResolvedValue(ok([sessionSummary(), sessionSummary({ sessionId: 's2', title: null, changedFiles: 0 })]))
    const { w } = await mountAt(OutputsView, '/outputs')
    expect(w.findAll('[data-testid=session-list] li').length).toBe(2)
    expect(w.text()).toContain('（未命名）')
    expect(w.get('[data-testid=outputs]').text()).toContain('選擇左側的 session')
  })

  it('選擇 session 後顯示推算的檔案變更，並說明不含 Bash 產生的檔案', async () => {
    api.listSessions = vi.fn().mockResolvedValue(ok([sessionSummary()]))
    api.getSessionOutputs = vi.fn().mockResolvedValue(ok(outputs))
    const { w, router } = await mountAt(OutputsView, '/outputs')
    await w.get('[data-testid=session-s1]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.session).toBe('s1')
    expect(api.getSessionOutputs).toHaveBeenCalledWith('s1')
    const t = w.get('[data-testid=file-table]').text()
    expect(t).toContain('app.ts')
    expect(t).toContain('Edit、Write')
    expect(t).toContain('README.md')
    const note = w.get('[data-testid=estimate-note]').text()
    expect(note).toContain('推算')
    expect(note).toContain('Bash')
  })

  it('從網址參數直接開啟指定 session（例如從今日總覽點入）', async () => {
    api.listSessions = vi.fn().mockResolvedValue(ok([sessionSummary()]))
    api.getSessionOutputs = vi.fn().mockResolvedValue(ok(outputs))
    const { w } = await mountAt(OutputsView, '/outputs?session=s1')
    expect(api.getSessionOutputs).toHaveBeenCalledWith('s1')
    expect(w.find('[data-testid=file-table]').exists()).toBe(true)
  })

  it('沒有變更任何檔案的 session 顯示說明', async () => {
    api.listSessions = vi.fn().mockResolvedValue(ok([sessionSummary({ changedFiles: 0 })]))
    api.getSessionOutputs = vi.fn().mockResolvedValue(ok({ session: sessionSummary({ changedFiles: 0 }), files: [] }))
    const { w } = await mountAt(OutputsView, '/outputs?session=s1')
    expect(w.get('[data-testid=no-files]').text()).toContain('沒有透過 Edit 或 Write')
  })

  it('找不到 session 時顯示提示；沒有任何 session 時提示匯入', async () => {
    api.listSessions = vi.fn().mockResolvedValue(ok([]))
    api.getSessionOutputs = vi.fn().mockResolvedValue(ok(null))
    const { w } = await mountAt(OutputsView, '/outputs?session=missing')
    expect(w.get('[data-testid=outputs]').text()).toContain('找不到這個 session')
    expect(w.get('[data-testid=empty-hint]').text()).toContain('設定')
  })

  it('資料庫尚未就緒時顯示提示', async () => {
    api.listSessions = vi.fn().mockResolvedValue(fail('DB_NOT_READY', '資料庫尚未就緒'))
    const { w } = await mountAt(OutputsView, '/outputs')
    expect(w.get('[data-testid=load-error]').text()).toContain('資料庫尚未就緒')
  })
})
