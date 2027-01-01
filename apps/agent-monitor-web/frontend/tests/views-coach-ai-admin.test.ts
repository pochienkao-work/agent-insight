import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import AdminCoachRunsView from '../src/app/views/AdminCoachRunsView.vue'
import { ADMIN, makeRouter, mockFetch, resetSession, type Handler } from './helpers'

const mounted: VueWrapper[] = []
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})
beforeEach(() => {
  resetSession()
  currentUser.value = ADMIN
  sessionChecked.value = true
})

const aiRun = (o: Record<string, unknown> = {}) => ({
  id: 7, trigger: 'manual_all', triggeredBy: 'admin', scope: { all: true }, tier: 'local', status: 'succeeded', total: 3, succeeded: 2, failed: 1,
  startedAt: '2026-11-11T13:00:00Z', finishedAt: '2026-11-11T13:05:00Z', error: null, ...o
})
const aiView = (o: Record<string, unknown> = {}) => ({
  settings: { tier: 'local', withBatch: false, independent: { enabled: false, hour: 4 } },
  batchSchedule: { enabled: true, hour: 3, timezone: 'Asia/Taipei' },
  warnings: [],
  llm: { enabled: true, allowCloud: false, tier: 'local', usable: true, message: null },
  running: null,
  runs: [aiRun(), aiRun({ id: 6, trigger: 'with_batch', triggeredBy: 'system', status: 'failed', error: '協作總覽 AI 分析目前不可用', succeeded: 0, failed: 0, total: 0 })],
  ...o
})
const BASE = (view: Record<string, unknown> = aiView()): Record<string, Handler> => ({
  'GET /api/admin/coach/runs': { body: [] },
  'GET /api/admin/coach/schedule': { body: { enabled: true, hour: 3, timezone: 'Asia/Taipei', schedulerRunning: false } },
  'GET /api/admin/coach/data-volume': { body: {} },
  'GET /api/admin/coach/ai-analysis': { body: view },
  'GET /api/admin/users': { body: [{ id: 2, account: 'alice', displayName: 'Alice', role: 'user', isActive: true, machines: [] }] },
  'GET /api/admin/coach/teams': { body: [{ id: 5, name: '研發一組', description: '', isActive: true, currentMembers: 2, totalMembers: 2 }] }
})

async function mountView(routes: Record<string, Handler>) {
  const f = mockFetch(routes)
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(AdminCoachRunsView, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return { w, f }
}

describe('分析批次管理：協作總覽 AI 分析卡片', () => {
  it('顯示目前設定、LLM 層級、說明與執行紀錄（含自動觸發與失敗原因）', async () => {
    const { w } = await mountView(BASE())
    expect(w.get('[data-testid="ai-card"]').text()).toContain('協作總覽 AI 分析')
    expect((w.get('[data-testid="ai-tier-local"]').element as HTMLInputElement).checked).toBe(true)
    expect((w.get('[data-testid="ai-with-batch"]').element as HTMLInputElement).checked).toBe(false)
    expect((w.get('[data-testid="ai-ind-hour"]').element as HTMLInputElement).value).toBe('4')
    const rows = w.findAll('[data-testid="ai-run-table"] tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('手動（全部）')
    expect(rows[0].text()).toContain('2 / 3')
    expect(rows[1].text()).toContain('隨每日批次')
    expect(rows[1].find('[data-testid="ai-run-fail-6"]').exists()).toBe(true)    // 失敗狀態是可點的連結
    expect(rows[0].find('[data-testid="ai-run-fail-7"]').exists()).toBe(false)  // 成功不是
    expect(w.find('[data-testid="ai-warning"]').exists()).toBe(false)
  })

  it('儲存設定：送出層級、隨批次與獨立排程；獨立排程早於批次+1 小時只提醒、仍可儲存', async () => {
    const saved = aiView({ settings: { tier: 'cloud', withBatch: true, independent: { enabled: true, hour: 3 } }, warnings: ['後端提醒：獨立排程應晚於批次'] })
    let current: Record<string, unknown> = aiView()
    const { w, f } = await mountView({
      ...BASE(),
      'GET /api/admin/coach/ai-analysis': () => ({ body: current }),   // 儲存後重新載入會拿到已儲存的設定
      'PUT /api/admin/coach/ai-analysis': () => ({ body: (current = saved) })
    })
    await w.get('[data-testid="ai-tier-cloud"]').setValue(true)
    await w.get('[data-testid="ai-with-batch"]').setValue(true)
    await w.get('[data-testid="ai-ind-enabled"]').setValue(true)
    await w.get('[data-testid="ai-ind-hour"]').setValue('3')
    expect(w.get('[data-testid="ai-warning"]').text()).toContain('至少 1 小時')   // 編輯當下即時提醒
    await w.get('[data-testid="ai-form"]').trigger('submit')
    await flushPromises()
    const put = f.calls.find((c) => c.method === 'PUT' && c.url === '/api/admin/coach/ai-analysis')!
    expect(put.body).toEqual({ tier: 'cloud', withBatch: true, independent: { enabled: true, hour: 3 } })
    expect(w.get('[data-testid="notice"]').text()).toContain('已更新')
    expect(w.get('[data-testid="ai-warning"]').text()).toContain('後端提醒')        // 儲存後以後端提醒為準
  })

  it('獨立排程時間足夠晚時不提醒', async () => {
    const { w } = await mountView(BASE())
    await w.get('[data-testid="ai-ind-enabled"]').setValue(true)
    await w.get('[data-testid="ai-ind-hour"]').setValue('4')
    expect(w.find('[data-testid="ai-warning"]').exists()).toBe(false)
  })

  it('LLM 不可用（例如選雲端但未開 allow_cloud）：顯示原因並停用手動執行', async () => {
    const v = aiView({ llm: { enabled: true, allowCloud: false, tier: 'cloud', usable: false, message: '已選擇雲端，但尚未在 LLM 管理頁開啟 allow_cloud，目前無法執行' } })
    const { w } = await mountView(BASE(v))
    expect(w.get('[data-testid="ai-llm-note"]').text()).toContain('allow_cloud')
    expect((w.get('[data-testid="ai-run-all"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((w.get('[data-testid="ai-run-selected"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('手動執行：全部使用者、指定使用者、指定團隊送出正確內容；未選對象時提示', async () => {
    const { w, f } = await mountView({ ...BASE(), 'POST /api/admin/coach/ai-analysis/runs': { status: 202, body: aiRun({ id: 8, status: 'running', finishedAt: null }) } })
    await w.get('[data-testid="ai-run-selected"]').trigger('click')
    expect(w.get('[data-testid="action-error"]').text()).toContain('選擇')
    expect(f.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    await w.get('[data-testid="ai-run-all"]').trigger('click')
    await flushPromises()
    expect(f.calls.filter((c) => c.method === 'POST').at(-1)!.body).toEqual({ mode: 'all' })
    expect(w.get('[data-testid="notice"]').text()).toContain('已開始')
    await w.get('[data-testid="ai-user-select"]').setValue('2')
    await w.get('[data-testid="ai-run-selected"]').trigger('click')
    await flushPromises()
    expect(f.calls.filter((c) => c.method === 'POST').at(-1)!.body).toEqual({ mode: 'selected', userIds: [2] })
    await w.get('[data-testid="ai-target-mode"]').setValue('team')
    await w.get('[data-testid="ai-team-select"]').setValue('5')
    await w.get('[data-testid="ai-run-selected"]').trigger('click')
    await flushPromises()
    expect(f.calls.filter((c) => c.method === 'POST').at(-1)!.body).toEqual({ mode: 'selected', teamId: 5 })
  })

  it('已有分析執行中：顯示進度並停用手動執行；遇到 409 顯示訊息', async () => {
    const running = aiRun({ id: 9, status: 'running', finishedAt: null, total: 10, succeeded: 3, failed: 1 })
    const { w } = await mountView({
      ...BASE(aiView({ running, runs: [running] })),
      'POST /api/admin/coach/ai-analysis/runs': { status: 409, body: { detail: '已有執行中的 AI 分析，請等它結束後再試' } }
    })
    expect(w.get('[data-testid="ai-running"]').text()).toContain('4 / 10')
    expect((w.get('[data-testid="ai-run-all"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('409 錯誤訊息會顯示', async () => {
    const { w } = await mountView({ ...BASE(), 'POST /api/admin/coach/ai-analysis/runs': { status: 409, body: { detail: '已有執行中的 AI 分析，請等它結束後再試' } } })
    await w.get('[data-testid="ai-run-all"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="action-error"]').text()).toContain('執行中')
  })

  it('AI 分析 API 載入失敗不影響批次管理本身', async () => {
    const routes = BASE()
    delete routes['GET /api/admin/coach/ai-analysis']
    const { w } = await mountView(routes)
    expect(w.find('[data-testid="ai-card"] [data-testid="ai-form"]').exists()).toBe(false)
    expect(w.get('[data-testid="run-form"]').exists()).toBe(true)
    expect(w.find('[data-testid="load-error"]').exists()).toBe(false)
  })

  it('點「失敗」開啟彈窗：顯示整批錯誤與各使用者失敗原因；可關閉', async () => {
    const failures = {
      run: aiRun({ id: 6, status: 'partial', error: '協作總覽 AI 分析目前不可用', succeeded: 1, failed: 2, total: 3 }),
      failures: [
        { userId: 2, account: 'alice', displayName: 'Alice', reason: 'LLM 分析失敗（輸出不合格或服務無回應），已重試仍未成功', cards: ['thinking', 'working'] },
        { userId: 3, account: 'bob', displayName: '', reason: '沒有可分析的資料：尚未執行過分析批次，或這位使用者在此批次沒有可分析的任務' }
      ]
    }
    const { w, f } = await mountView({ ...BASE(), 'GET /api/admin/coach/ai-analysis/runs/6/failures': { body: failures } })
    await w.get('[data-testid="ai-run-fail-6"]').trigger('click')
    await flushPromises()
    expect(f.calls.some((c) => c.url === '/api/admin/coach/ai-analysis/runs/6/failures')).toBe(true)
    const d = document.body.querySelector('[data-testid="ai-fail-dialog"]') as HTMLElement
    expect(d.getAttribute('role')).toBe('dialog')
    expect(d.textContent).toContain('#6')
    expect(document.body.querySelector('[data-testid="ai-fail-run-error"]')!.textContent).toContain('目前不可用')
    expect(document.body.querySelector('[data-testid="ai-fail-user-2"]')!.textContent).toContain('輸出不合格')
    expect(document.body.querySelector('[data-testid="ai-fail-user-3"]')!.textContent).toContain('bob')
    expect(document.body.querySelector('[data-testid="ai-fail-cards-2"]')!.textContent).toMatch(/Thinking.*、Working/)
    ;(document.body.querySelector('[data-testid="ai-fail-close"]') as HTMLElement).click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="ai-fail-dialog"]')).toBeNull()
  })

  it('失敗原因載入失敗時彈窗顯示錯誤訊息；ESC 可關閉', async () => {
    const { w } = await mountView({ ...BASE(), 'GET /api/admin/coach/ai-analysis/runs/6/failures': { status: 404, body: { detail: '找不到 AI 分析執行 #6' } } })
    await w.get('[data-testid="ai-run-fail-6"]').trigger('click')
    await flushPromises()
    expect(document.body.querySelector('[data-testid="ai-fail-error"]')!.textContent).toContain('找不到')
    document.body.querySelector('[data-testid="ai-fail-backdrop"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.body.querySelector('[data-testid="ai-fail-dialog"]')).toBeNull()
  })
})
