import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import EvidenceExplorerView from '../src/app/views/EvidenceExplorerView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'
import * as fx from './fixtures-admin'

const mounted: VueWrapper[] = []
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()))
beforeEach(() => {
  resetSession()
  currentUser.value = USER
  sessionChecked.value = true
})

const item = (o: Record<string, unknown> = {}) => ({
  id: 1, behavior: 'task_planning', label: '任務規劃', source: 'claude-code', sessionId: 'S1', sessionTitle: null, turnId: 'e1',
  evidenceType: 'user_text', observation: '觀察到使用者要求或提供計畫／步驟', confidence: 0.65, detector: 'rule+llm', ruleKey: 'plan.user',
  ts: '2026-11-02T10:00:00Z', hasMessage: true, hasTool: false, ...o
})
const list = (items: unknown[], o: Record<string, unknown> = {}) => ({
  subjectCode: 'U-3f9a1c07be', run: { id: 3, ruleVersion: 2 }, total: items.length, limit: 25, offset: 0, items,
  facets: { behavior: { task_planning: 2, skill_invocation: 1 }, source: { 'claude-code': 3 }, detector: { rule: 2, 'rule+llm': 1 } }, ...o
})
const source = (o: Record<string, unknown> = {}) => ({
  subjectCode: 'U-3f9a1c07be', evidenceId: 1, behavior: 'task_planning', observation: '觀察到…', confidence: 0.65, detector: 'rule+llm', sessionId: 'S1', source: 'claude-code',
  message: { id: 5, role: 'user', ts: '2026-11-02T10:00:00Z', model: null, skill: null, command: null, sidechain: false, sessionTitle: null, text: '請先規劃一下再動手', truncated: false },
  tools: [{ toolUseId: 't1', name: 'update_plan', filePath: null, skill: null, isEvidence: true }],
  context: [{ id: 6, role: 'assistant', ts: '2026-11-02T10:00:05Z', text: '好的，以下是計畫' }], ...o
})

async function mountView(routes: Record<string, Handler>) {
  const f = mockFetch(routes)
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(EvidenceExplorerView, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return { w, f }
}

const OK = (): Record<string, Handler> => ({
  'GET /api/coach/me/evidence': { body: list([item(), item({ id: 2, behavior: 'skill_invocation', label: 'Skill 呼叫', observation: '觀察到呼叫 Skill「x」', confidence: 0.9, detector: 'rule', ruleKey: 'skill.fact', evidenceType: 'skill', hasTool: true }), item({ id: 3, confidence: 0.3, detector: 'rule', evidenceType: 'session_pattern', hasMessage: false })]) },
  'GET /api/coach/me/evidence/1/source': { body: source() },
  'GET /api/coach/me/evidence/3/source': { body: source({ evidenceId: 3, message: null, tools: [], context: [] }) }
})

describe('行為證據（一般使用者）', () => {
  it('載入本人的證據；顯示觀察、信心與偵測方式，不顯示原始對話', async () => {
    const { w, f } = await mountView(OK())
    expect(f.calls[0].url.startsWith('/api/coach/me/evidence')).toBe(true)
    expect(w.find('[data-testid="subject-select"]').exists()).toBe(false) // 一般使用者沒有對象選擇器
    const rows = w.findAll('[data-testid="evidence-table"] tbody tr')
    expect(rows).toHaveLength(3)
    expect(rows[0].text()).toContain('觀察到使用者要求或提供計畫')
    expect(rows[0].text()).toContain('65%')
    expect(rows[0].text()).toContain('規則＋LLM')
    expect(rows[2].text()).toContain('整體概況')
    expect(w.get('[data-testid="summary"]').text()).toContain('共 3 筆')
    expect(w.get('[data-testid="summary"]').text()).toContain('U-3f9a1c07be')
    expect(w.text()).not.toContain('請先規劃一下再動手')
    expect(w.text()).toContain('資料沒有記錄，不代表沒有做')
  })

  it('篩選會把條件送到後端並回到第一頁；篩選選項顯示各面向的筆數', async () => {
    const { w, f } = await mountView(OK())
    const opts = w.get('[data-testid="f-behavior"]').findAll('option').map((o) => o.text())
    expect(opts).toContain('任務規劃（2）')
    await w.get('[data-testid="f-behavior"]').setValue('task_planning')
    await w.get('[data-testid="f-source"]').setValue('claude-code')
    await w.get('[data-testid="f-detector"]').setValue('rule')
    await w.get('[data-testid="f-conf"]').setValue('0.6')
    await w.get('[data-testid="f-from"]').setValue('2026-11-01')
    await w.get('[data-testid="f-to"]').setValue('2026-11-02')
    await w.get('[data-testid="filters"]').trigger('submit')
    await flushPromises()
    const last = f.calls.filter((c) => c.url.startsWith('/api/coach/me/evidence?')).at(-1)!
    const q = new URL(last.url, 'http://x').searchParams
    expect(q.get('behavior')).toBe('task_planning')
    expect(q.get('source')).toBe('claude-code')
    expect(q.get('detector')).toBe('rule')
    expect(q.get('minConfidence')).toBe('0.6')
    expect(q.get('offset')).toBe('0')
    expect(new Date(q.get('to')!).getTime() - new Date(q.get('from')!).getTime()).toBe(2 * 24 * 3600 * 1000) // 「到（含）」＝隔天 0 點
  })

  it('清除篩選會移除所有條件', async () => {
    const { w, f } = await mountView(OK())
    await w.get('[data-testid="f-behavior"]').setValue('task_planning')
    await w.get('[data-testid="filters"]').trigger('submit')
    await flushPromises()
    await w.get('[data-testid="f-reset"]').trigger('click')
    await flushPromises()
    const last = f.calls.filter((c) => c.url.startsWith('/api/coach/me/evidence?')).at(-1)!
    expect(new URL(last.url, 'http://x').searchParams.get('behavior')).toBeNull()
  })

  it('點一筆證據會載入並顯示原始訊息（已遮罩）、工具呼叫與前後文', async () => {
    const { w, f } = await mountView(OK())
    await w.get('[data-testid="ev-1"]').trigger('click')
    await flushPromises()
    expect(f.calls.some((c) => c.url === '/api/coach/me/evidence/1/source')).toBe(true)
    expect(w.get('[data-testid="source-text"]').text()).toBe('請先規劃一下再動手')
    expect(w.get('[data-testid="source-tools"]').text()).toContain('update_plan')
    expect(w.get('[data-testid="source-tools"]').text()).toContain('證據依據')
    expect(w.get('[data-testid="source-tools"]').text()).toContain('沒有指令內容與執行結果')
    expect(w.get('[data-testid="source-context"]').text()).toContain('好的，以下是計畫')
  })

  it('整體概況類證據沒有單一原始訊息', async () => {
    const { w } = await mountView(OK())
    await w.get('[data-testid="ev-3"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="no-message"]').exists()).toBe(true)
    expect(w.find('[data-testid="source-text"]').exists()).toBe(false)
  })

  it('取得原始訊息失敗（例如 404）顯示訊息，不影響清單', async () => {
    const { w } = await mountView({ ...OK(), 'GET /api/coach/me/evidence/1/source': { status: 404, body: { detail: '找不到原始訊息' } } })
    await w.get('[data-testid="ev-1"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="source-error"]').text()).toContain('找不到原始訊息')
    expect(w.findAll('[data-testid="evidence-table"] tbody tr')).toHaveLength(3)
  })

  it('長訊息被截斷時提示', async () => {
    const { w } = await mountView({ ...OK(), 'GET /api/coach/me/evidence/1/source': { body: source({ message: { ...source().message, truncated: true } }) } })
    await w.get('[data-testid="ev-1"]').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('內容過長')
  })

  it('分頁：超過一頁才顯示；下一頁送出 offset', async () => {
    const many = Array.from({ length: 25 }, (_, i) => item({ id: i + 10 }))
    const { w, f } = await mountView({ 'GET /api/coach/me/evidence': { body: list(many, { total: 60 }) } })
    expect(w.get('[data-testid="pager"]').text()).toContain('1 / 3')
    expect((w.get('[data-testid="prev"]').element as HTMLButtonElement).disabled).toBe(true)
    await w.get('[data-testid="next"]').trigger('click')
    await flushPromises()
    expect(new URL(f.calls.filter((c) => c.url.startsWith('/api/coach/me/evidence?')).at(-1)!.url, 'http://x').searchParams.get('offset')).toBe('25')
    expect(w.get('[data-testid="pager"]').text()).toContain('2 / 3')
  })

  it('沒有結果時說明「資料沒有記錄不等於沒有做」；尚無批次時提示', async () => {
    const { w } = await mountView({ 'GET /api/coach/me/evidence': { body: list([], { total: 0 }) } })
    expect(w.get('[data-testid="empty"]').text()).toContain('不等於沒有做')
    const r = await mountView({ 'GET /api/coach/me/evidence': { body: list([], { total: 0, run: null }) } })
    expect(r.w.get('[data-testid="no-run"]').exists()).toBe(true)
  })

  it('載入失敗顯示訊息', async () => {
    const { w } = await mountView({ 'GET /api/coach/me/evidence': { status: 500, body: { detail: '壞了' } } })
    expect(w.get('[data-testid="load-error"]').text()).toContain('壞了')
  })
})

describe('行為證據（管理員）', () => {
  beforeEach(() => {
    currentUser.value = ADMIN
  })

  it('先選擇使用者才載入；改走 subjects/{id}/evidence', async () => {
    const { w, f } = await mountView({
      'GET /api/admin/users': { body: [fx.adminRow(), fx.adminUser()] },
      'GET /api/coach/subjects/2/evidence': { body: list([item()]) },
      'GET /api/coach/subjects/2/evidence/1/source': { body: source() }
    })
    expect(w.get('[data-testid="pick-hint"]').exists()).toBe(true)
    expect(f.calls.some((c) => c.url.startsWith('/api/coach/'))).toBe(false) // 未選擇前不查任何個人資料
    await w.get('[data-testid="subject-select"]').setValue('2')
    await flushPromises()
    expect(f.calls.some((c) => c.url.startsWith('/api/coach/subjects/2/evidence?'))).toBe(true)
    expect(w.findAll('[data-testid="evidence-table"] tbody tr')).toHaveLength(1)
    await w.get('[data-testid="ev-1"]').trigger('click')
    await flushPromises()
    expect(f.calls.some((c) => c.url === '/api/coach/subjects/2/evidence/1/source')).toBe(true)
    expect(w.text()).toContain('留下存取紀錄')
  })
})

describe('路由', () => {
  it('登入使用者都可進入；未登入導向登入', async () => {
    mockFetch({})
    currentUser.value = USER
    const r = makeRouter()
    await r.push('/coach/evidence')
    expect(r.currentRoute.value.name).toBe('coach-evidence')
    currentUser.value = null
    const r2 = makeRouter()
    await r2.push('/coach/evidence')
    expect(r2.currentRoute.value.name).toBe('login')
  })
})
