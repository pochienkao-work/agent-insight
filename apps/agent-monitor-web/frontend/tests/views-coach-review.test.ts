import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import AdminCoachReviewView from '../src/app/views/AdminCoachReviewView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'

const mounted: VueWrapper[] = []
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()))
beforeEach(() => {
  resetSession()
  currentUser.value = ADMIN
  sessionChecked.value = true
})

const item = (o: Record<string, unknown> = {}) => ({
  evidenceId: 11, userId: 2, subjectCode: 'U-3f9a1c07be', source: 'claude-code', behavior: 'task_planning', label: '任務規劃',
  observation: '觀察到使用者要求或提供計畫／步驟', confidence: 0.65, detector: 'rule+llm', ruleKey: 'plan.user', hasMessage: true, hasTool: false, ...o
})
const group = (o: Record<string, unknown> = {}) => ({
  behavior: 'task_planning', label: '任務規劃', detector: 'rule+llm', reviewed: 12, correct: 11, incorrect: 1, unclear: 0, precision: 0.9167, sufficient: true,
  evidenceInLatestRun: 30, suggestion: '精確度高，若整體誤判可接受，可考慮降一層偵測（以新規則集版本調整）', rules: [], ...o
})
const SUMMARY = (o: Record<string, unknown> = {}) => ({
  run: { id: 3, ruleVersion: 2, startedAt: '2026-11-02T10:00:00Z' }, minReviewed: 10, groups: [group()],
  agreement: { B: { task_planning: { candidates: 10, confirmed: 7 } }, C: { problem_definition: { sessions: 20, llm: 12, rule: 8, both: 6 } } },
  limits: '抽樣只能衡量精確度，不能得知召回率（沒被抓到的行為不會出現在證據中）；樣本少於 10 筆的統計不具參考價值。', ...o
})
const OK = (): Record<string, Handler> => ({
  'GET /api/admin/coach/review/sample': { body: { run: { id: 3 }, remaining: 25, items: [item(), item({ evidenceId: 12, ruleKey: 'plan.assistant' })] } },
  'GET /api/admin/coach/review/summary': { body: SUMMARY() },
  'GET /api/coach/subjects/2/evidence/11/source': {
    body: { subjectCode: 'U-3f9a1c07be', evidenceId: 11, message: { id: 5, role: 'user', ts: '2026-11-02T10:00:00Z', text: '請先規劃一下再動手', truncated: false }, tools: [{ toolUseId: 't', name: 'update_plan', filePath: null, skill: null, isEvidence: true }], context: [] }
  }
})

async function mountView(routes: Record<string, Handler>) {
  const f = mockFetch(routes)
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(AdminCoachReviewView, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return { w, f }
}

describe('人工抽樣審閱', () => {
  it('顯示抽樣、統計、局限說明與規則／LLM 一致程度', async () => {
    const { w } = await mountView(OK())
    expect(w.findAll('[data-testid="sample-table"] tbody tr')).toHaveLength(2)
    expect(w.get('[data-testid="remaining"]').text()).toContain('25')
    expect(w.get('[data-testid="limits"]').text()).toContain('召回率')
    const g = w.get('[data-testid="group-task_planning-rule+llm"]').text()
    expect(g).toContain('92%')
    expect(g).toContain('降一層')
    expect(w.get('[data-testid="agreement-table"]').text()).toContain('LLM 確認 7（70%）')
    expect(w.get('[data-testid="agreement-table"]').text()).toContain('兩者皆有 6')
  })

  it('點選一筆載入來源（透過 subjects/{userId}），判定後送出並重新載入', async () => {
    const { w, f } = await mountView({ ...OK(), 'POST /api/admin/coach/review': { status: 201, body: { ok: true } } })
    await w.get('[data-testid="sample-11"]').trigger('click')
    await flushPromises()
    expect(f.calls.some((c) => c.url === '/api/coach/subjects/2/evidence/11/source')).toBe(true)
    expect(w.get('[data-testid="source-text"]').text()).toBe('請先規劃一下再動手')
    await w.get('[data-testid="note"]').setValue('規則命中正確')
    await w.get('[data-testid="v-incorrect"]').trigger('click')
    await flushPromises()
    const post = f.calls.find((c) => c.method === 'POST')!
    expect(post.body).toEqual({ evidenceId: 11, verdict: 'incorrect', note: '規則命中正確' })
    expect(w.get('[data-testid="notice"]').text()).toContain('誤判')
    expect(f.calls.filter((c) => c.url.startsWith('/api/admin/coach/review/sample')).length).toBe(2)   // 判定後重抽（已審閱者不再出現）
  })

  it('抽樣條件送到後端', async () => {
    const { w, f } = await mountView(OK())
    await w.get('[data-testid="s-behavior"]').setValue('rework')
    await w.get('[data-testid="s-detector"]').setValue('rule')
    await w.get('[data-testid="s-n"]').setValue('5')
    await w.get('[data-testid="s-seed"]').setValue('9')
    await w.get('[data-testid="sample-form"]').trigger('submit')
    await flushPromises()
    const q = new URL(f.calls.filter((c) => c.url.startsWith('/api/admin/coach/review/sample')).at(-1)!.url, 'http://x').searchParams
    expect(Object.fromEntries(q)).toEqual({ behavior: 'rework', detector: 'rule', n: '5', seed: '9' })
  })

  it('整體概況類證據沒有原始訊息；來源取得失敗顯示訊息但仍可判定', async () => {
    const { w } = await mountView({
      ...OK(),
      'GET /api/coach/subjects/2/evidence/12/source': { body: { evidenceId: 12, message: null, tools: [], context: [] } },
      'GET /api/coach/subjects/2/evidence/11/source': { status: 404, body: { detail: '找不到原始訊息' } }
    })
    await w.get('[data-testid="sample-12"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="no-message"]').exists()).toBe(true)
    await w.get('[data-testid="sample-11"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="source-error"]').text()).toContain('找不到原始訊息')
    expect(w.get('[data-testid="v-unclear"]').exists()).toBe(true)
  })

  it('樣本不足的統計標示「樣本少」；沒有審閱紀錄時顯示空狀態', async () => {
    const { w } = await mountView({ ...OK(), 'GET /api/admin/coach/review/summary': { body: SUMMARY({ groups: [group({ reviewed: 3, sufficient: false, suggestion: null, precision: null })] }) } })
    expect(w.get('[data-testid="group-task_planning-rule+llm"]').text()).toContain('樣本少')
    const r = await mountView({ ...OK(), 'GET /api/admin/coach/review/summary': { body: SUMMARY({ groups: [], agreement: null }) } })
    expect(r.w.get('[data-testid="summary-empty"]').exists()).toBe(true)
  })

  it('後端錯誤（例如判定失敗）顯示訊息；載入失敗顯示訊息', async () => {
    const { w } = await mountView({ ...OK(), 'POST /api/admin/coach/review': { status: 404, body: { detail: '找不到此證據（只能審閱最新批次的證據）' } } })
    await w.get('[data-testid="sample-11"]').trigger('click')
    await flushPromises()
    await w.get('[data-testid="v-correct"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="action-error"]').text()).toContain('只能審閱最新批次')
    const bad = await mountView({ 'GET /api/admin/coach/review/sample': { status: 500, body: { detail: '壞了' } }, 'GET /api/admin/coach/review/summary': { body: SUMMARY() } })
    expect(bad.w.get('[data-testid="load-error"]').text()).toContain('壞了')
  })

  it('沒有可抽的證據顯示空狀態', async () => {
    const { w } = await mountView({ ...OK(), 'GET /api/admin/coach/review/sample': { body: { run: null, remaining: 0, items: [] } } })
    expect(w.get('[data-testid="sample-empty"]').exists()).toBe(true)
  })
})

describe('路由權限', () => {
  it('一般使用者不得進入；管理者可進入', async () => {
    mockFetch({})
    currentUser.value = USER
    const r1 = makeRouter()
    await r1.push('/admin/coach-review')
    expect(r1.currentRoute.value.name).toBe('today')
    currentUser.value = ADMIN
    const r2 = makeRouter()
    await r2.push('/admin/coach-review')
    expect(r2.currentRoute.value.name).toBe('admin-coach-review')
  })
})
