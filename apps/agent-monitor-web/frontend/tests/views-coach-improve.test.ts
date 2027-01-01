import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import EvidenceExplorerView from '../src/app/views/EvidenceExplorerView.vue'
import ImproveCoachView from '../src/app/views/ImproveCoachView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'
import * as fx from './fixtures-admin'

const mounted: VueWrapper[] = []
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()))
beforeEach(() => {
  resetSession()
  currentUser.value = USER
  sessionChecked.value = true
})

const rec = (o: Record<string, unknown> = {}) => ({
  area: 'task_planning', label: '任務規劃', phase: 1, phaseLabel: '任務規劃', priority: 'high',
  observation: '在 10 個適用任務中，可可靠評估的有 10 個，其中 1 個（10%）觀察到任務規劃的跡象；參考比率為 50%。',
  judgement: '規劃跡象偏少：較多任務可能是直接要求 Agent 動手。', action: '1. 先請 Agent 只輸出計畫\n2. 確認後再執行',
  evidence: [{ type: 'rate', behavior: 'task_planning', explorer: { behavior: 'task_planning' } }, { type: 'sessions_without', sessions: ['s1'] }],
  confidence: 0.65, basis: 'llm', generatedBy: 'template', estimate: null, feedback: null, planStatus: 'todo', ...o
})
const RECS = (o: Record<string, unknown> = {}) => ({
  subjectCode: 'U-3f9a1c07be', run: { id: 3, ruleVersion: 2, startedAt: '2026-11-02T10:00:00Z' }, disclaimer: '分數是依可觀察的互動紀錄推得的暫行指標，不得單獨作為考核…',
  recommendations: [rec(), rec({ area: 'cost_efficiency', label: '成本效率', phase: 3, phaseLabel: 'Agent 協作', priority: 'low', basis: 'fact', planStatus: null,
    observation: '有 4 個簡單任務使用了高階模型，合計費用約 6.00 USD。', evidence: [{ type: 'cost', sessions: ['a'] }],
    estimate: { currency: 'USD', candidateTasks: 4, currentCost: 6, estimatedSavings: 5.88, assumptions: ['假設品質足以完成簡單任務（未驗證）'] } })],
  notEvaluated: [{ area: 'verification', label: '結果驗證', reason: '需要 LLM 判讀（目前只有粗略規則後備，不計分）' }], areas: {}, ...o
})
const item = (area: string, phase: number, o: Record<string, unknown> = {}) => ({ area, label: area, phase, title: `改善${area}`, action: 'a', priority: 'high', status: 'todo', active: true, completedAt: null, ...o })
const PLAN = (o: Record<string, unknown> = {}) => ({
  subjectCode: 'U-3f9a1c07be', focusPhase: 1, progress: { done: 1, total: 2 }, disclaimer: 'd',
  phases: [{ phase: 1, label: '任務規劃', items: [item('task_planning', 1)] }, { phase: 2, label: '執行品質', items: [] },
           { phase: 3, label: 'Agent 協作', items: [item('cost_efficiency', 3, { status: 'done', completedAt: '2026-11-02T10:00:00Z' })] }], ...o
})
const OK = (): Record<string, Handler> => ({
  'GET /api/coach/me/recommendations': { body: RECS() },
  'GET /api/coach/me/plan': { body: PLAN() }
})

async function mountView(view: object, routes: Record<string, Handler>, path = '/') {
  const f = mockFetch(routes)
  const router = makeRouter()
  router.push(path)
  await router.isReady()
  const w = mount(view, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return { w, f }
}

describe('改善教練（本人）', () => {
  it('每項建議分成觀察事實／分析判斷／建議行動，附信心、證據連結與優先度', async () => {
    const { w } = await mountView(ImproveCoachView, OK())
    const r = w.get('[data-testid="rec-task_planning"]')
    expect(r.get('[data-testid="observation"]').text()).toContain('1 個（10%）')
    expect(r.get('[data-testid="judgement"]').text()).toContain('規劃跡象偏少')
    expect(r.get('[data-testid="action"]').text()).toContain('1. 先請 Agent 只輸出計畫')
    expect(r.text()).toContain('優先處理')
    expect(r.text()).toContain('信心 65%')
    expect(r.text()).toContain('第 1 階段')
    expect(r.get('[data-testid="evidence-link"]').attributes('href')).toContain('behavior=task_planning')
    expect(w.get('[data-testid="run-info"]').text()).toContain('批次 #3')
  })

  it('成本建議明確標示估算與前提', async () => {
    const { w } = await mountView(ImproveCoachView, OK())
    const e = w.get('[data-testid="rec-cost_efficiency"] [data-testid="estimate"]').text()
    expect(e).toContain('估算（不是帳單）')
    expect(e).toContain('5.88 USD')
    expect(e).toContain('未驗證')
  })

  it('資料不足的領域說明原因，並附免責聲明', async () => {
    const { w } = await mountView(ImproveCoachView, OK())
    expect(w.get('[data-testid="not-evaluated"]').text()).toContain('結果驗證')
    expect(w.get('[data-testid="not-evaluated"]').text()).toContain('需要 LLM')
    expect(w.get('[data-testid="not-evaluated"]').text()).toContain('不等於沒有做')
    expect(w.get('[data-testid="disclaimer"]').text()).toContain('不得單獨作為考核')
  })

  it('個人改善計畫依三階段呈現，標出目前重點與進度', async () => {
    const { w } = await mountView(ImproveCoachView, OK())
    expect(w.get('[data-testid="progress"]').text()).toContain('已完成 1 / 2')
    expect(w.get('[data-testid="phase-1"]').text()).toContain('目前重點')
    expect(w.get('[data-testid="phase-2"]').text()).toContain('沒有項目')
    expect(w.get('[data-testid="plan-cost_efficiency"]').text()).toContain('已完成')
  })

  it('標記計畫項目狀態：呼叫 PUT 並重新載入', async () => {
    const { w, f } = await mountView(ImproveCoachView, { ...OK(), 'PUT /api/coach/me/plan/items/task_planning': { body: PLAN() } })
    expect((w.get('[data-testid="set-task_planning-todo"]').element as HTMLButtonElement).disabled).toBe(true)   // 目前就是待處理
    await w.get('[data-testid="set-task_planning-done"]').trigger('click')
    await flushPromises()
    const put = f.calls.find((c) => c.method === 'PUT')!
    expect(put.url).toBe('/api/coach/me/plan/items/task_planning')
    expect(put.body).toEqual({ status: 'done' })
    expect(f.calls.filter((c) => c.url === '/api/coach/me/plan').length).toBe(2)
    expect(w.get('[data-testid="notice"]').text()).toContain('已完成')
  })

  it('回饋：送出評價（含備註），並說明不影響分數', async () => {
    const { w, f } = await mountView(ImproveCoachView, { ...OK(), 'PUT /api/coach/me/feedback/task_planning': { body: { ok: true } } })
    await w.get('[data-testid="rec-task_planning"] [data-testid="fb-note-toggle"]').trigger('click')
    await w.get('[data-testid="fb-note"]').setValue('其實有規劃')
    await w.get('[data-testid="fb-task_planning-inaccurate"]').trigger('click')
    await flushPromises()
    const put = f.calls.find((c) => c.method === 'PUT')!
    expect(put.url).toBe('/api/coach/me/feedback/task_planning')
    expect(put.body).toEqual({ rating: 'inaccurate', note: '其實有規劃' })
    expect(w.get('[data-testid="notice"]').text()).toContain('不影響任何分數')
  })

  it('已回饋的選項會標示；後端錯誤顯示訊息', async () => {
    const withFb = RECS({ recommendations: [rec({ feedback: { rating: 'adopted', note: '' } })] })
    const { w } = await mountView(ImproveCoachView, { 'GET /api/coach/me/recommendations': { body: withFb }, 'GET /api/coach/me/plan': { body: PLAN() } })
    expect(w.get('[data-testid="fb-task_planning-adopted"]').classes()).toContain('primary')
    const bad = await mountView(ImproveCoachView, { ...OK(), 'PUT /api/coach/me/feedback/task_planning': { status: 404, body: { detail: '目前沒有這項建議，無法回饋' } } })
    await bad.w.get('[data-testid="fb-task_planning-useless"]').trigger('click')
    await flushPromises()
    expect(bad.w.get('[data-testid="action-error"]').text()).toContain('目前沒有這項建議')
  })

  it('沒有批次、沒有建議、載入失敗的空狀態', async () => {
    const none = await mountView(ImproveCoachView, { 'GET /api/coach/me/recommendations': { body: RECS({ run: null, recommendations: [], notEvaluated: [] }) }, 'GET /api/coach/me/plan': { body: PLAN({ progress: { done: 0, total: 0 }, phases: [] }) } })
    expect(none.w.get('[data-testid="no-run"]').exists()).toBe(true)
    const empty = await mountView(ImproveCoachView, { 'GET /api/coach/me/recommendations': { body: RECS({ recommendations: [], notEvaluated: [] }) }, 'GET /api/coach/me/plan': { body: PLAN({ progress: { done: 0, total: 0 } }) } })
    expect(empty.w.get('[data-testid="rec-empty"]').exists()).toBe(true)
    expect(empty.w.get('[data-testid="plan-empty"]').exists()).toBe(true)
    const bad = await mountView(ImproveCoachView, { 'GET /api/coach/me/recommendations': { status: 500, body: { detail: '壞了' } }, 'GET /api/coach/me/plan': { body: PLAN() } })
    expect(bad.w.get('[data-testid="load-error"]').text()).toContain('壞了')
  })
})

describe('改善教練（管理員）', () => {
  beforeEach(() => {
    currentUser.value = ADMIN
  })

  it('先選擇使用者；檢視他人時計畫與回饋為唯讀', async () => {
    const { w, f } = await mountView(ImproveCoachView, {
      'GET /api/admin/users': { body: [fx.adminRow(), fx.adminUser()] },
      'GET /api/coach/subjects/2/recommendations': { body: RECS() },
      'GET /api/coach/subjects/2/plan': { body: PLAN() }
    })
    expect(w.get('[data-testid="pick-hint"]').exists()).toBe(true)
    expect(f.calls.some((c) => c.url.startsWith('/api/coach/'))).toBe(false)
    await w.get('[data-testid="subject-select"]').setValue('2')
    await flushPromises()
    expect(f.calls.some((c) => c.url === '/api/coach/subjects/2/recommendations')).toBe(true)
    expect(w.find('[data-testid="rec-task_planning"]').exists()).toBe(true)
    expect(w.find('[data-testid="fb-task_planning"]').exists()).toBe(false)
    expect(w.find('[data-testid="set-task_planning-done"]').exists()).toBe(false)
    expect(w.text()).toContain('只有本人能修改')
  })
})

describe('Evidence Explorer 接受從改善教練帶來的行為篩選', () => {
  it('?behavior=task_planning 會作為初始篩選條件送到後端', async () => {
    const { f } = await mountView(EvidenceExplorerView, {
      'GET /api/coach/me/evidence': { body: { subjectCode: 'U-1', run: null, total: 0, limit: 25, offset: 0, items: [], facets: { behavior: {}, source: {}, detector: {} } } }
    }, '/coach/evidence?behavior=task_planning')
    const q = new URL(f.calls.find((c) => c.url.startsWith('/api/coach/me/evidence?'))!.url, 'http://x').searchParams
    expect(q.get('behavior')).toBe('task_planning')
  })
})

describe('路由', () => {
  it('登入使用者可進入；未登入導向登入', async () => {
    mockFetch({})
    const r = makeRouter()
    await r.push('/coach/improve')
    expect(r.currentRoute.value.name).toBe('coach-improve')
    currentUser.value = null
    const r2 = makeRouter()
    await r2.push('/coach/improve')
    expect(r2.currentRoute.value.name).toBe('login')
  })
})
