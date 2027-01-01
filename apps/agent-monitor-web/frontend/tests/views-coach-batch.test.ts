import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import AdminCoachFeasibilityView from '../src/app/views/AdminCoachFeasibilityView.vue'
import AdminCoachRunsView from '../src/app/views/AdminCoachRunsView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'

const mounted: VueWrapper[] = []
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()))
beforeEach(() => {
  resetSession()
  currentUser.value = ADMIN
  sessionChecked.value = true
})

const run = (o: Record<string, unknown> = {}) => ({
  id: 3, trigger: 'manual', triggeredBy: 'admin', periodFrom: '2026-10-03T00:00:00Z', periodTo: '2026-11-04T00:00:00Z',
  ruleSetId: 1, ruleVersion: 1, status: 'succeeded', error: null,
  stats: { tasks: 168, users: 1, unmappedSessions: 4, tasksBySource: { 'claude-code': 143 } },
  startedAt: '2026-11-02T13:00:00Z', finishedAt: '2026-11-02T13:00:01Z', durationMs: 960, rerunOf: null, ...o
})
const RUNS_OK = (): Record<string, Handler> => ({
  'GET /api/admin/coach/runs': { body: [run(), run({ id: 2, status: 'failed', error: 'RuntimeError: 模擬失敗', durationMs: 20, stats: {} })] },
  'GET /api/admin/coach/schedule': { body: { enabled: true, hour: 3, timezone: 'Asia/Taipei', schedulerRunning: false } },
  'GET /api/admin/coach/data-volume': { body: { coach_task: { rows: 168, bytes: 65536 }, coach_run: { rows: 2, bytes: 8192 } } }
})

async function mountView(view: object, routes: Record<string, Handler>) {
  const f = mockFetch(routes)
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(view, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return { w, f }
}

describe('分析批次管理', () => {
  it('列出批次、狀態、錯誤、耗時與資料量；排程未啟動時提示', async () => {
    const { w } = await mountView(AdminCoachRunsView, RUNS_OK())
    const rows = w.findAll('[data-testid="run-table"] tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('成功')
    expect(rows[0].text()).toContain('960 ms')
    expect(rows[1].text()).toContain('失敗')
    expect(w.get('[data-testid="run-error"]').text()).toContain('模擬失敗')
    expect(w.get('[data-testid="volume-table"]').text()).toContain('coach_task')
    expect(w.get('[data-testid="scheduler-off"]').exists()).toBe(true)
    expect((w.get('[data-testid="schedule-hour"]').element as HTMLInputElement).value).toBe('3')
  })

  it('手動開始：留空期間送出空物件；只填一邊不送出', async () => {
    const { w, f } = await mountView(AdminCoachRunsView, { ...RUNS_OK(), 'POST /api/admin/coach/runs': { status: 202, body: run({ id: 4 }) } })
    await w.get('[data-testid="run-from"]').setValue('2026-10-01')
    await w.get('[data-testid="run-form"]').trigger('submit')
    expect(w.get('[data-testid="action-error"]').text()).toContain('起訖')
    expect(f.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    await w.get('[data-testid="run-from"]').setValue('')
    await w.get('[data-testid="run-form"]').trigger('submit')
    await flushPromises()
    const post = f.calls.find((c) => c.method === 'POST')!
    expect(post.url).toBe('/api/admin/coach/runs')
    expect(post.body).toEqual({})
    expect(w.get('[data-testid="notice"]').text()).toContain('已開始')
  })

  it('重跑遇到 409 顯示訊息；儲存排程送出啟用與時間', async () => {
    const { w, f } = await mountView(AdminCoachRunsView, {
      ...RUNS_OK(),
      'POST /api/admin/coach/runs/2/rerun': { status: 409, body: { detail: '已有執行中的分析批次，請等它結束後再試' } },
      'PUT /api/admin/coach/schedule': { body: { enabled: false, hour: 5, timezone: 'Asia/Taipei', schedulerRunning: true } }
    })
    await w.get('[data-testid="run-row-2"] [data-testid="run-rerun"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="action-error"]').text()).toContain('執行中')
    await w.get('[data-testid="schedule-enabled"]').setValue(false)
    await w.get('[data-testid="schedule-hour"]').setValue('5')
    await w.get('[data-testid="schedule-form"]').trigger('submit')
    await flushPromises()
    const put = f.calls.find((c) => c.method === 'PUT')!
    expect(put.body).toEqual({ enabled: false, hour: 5 })
  })

  it('有批次執行中時不可再開始或重跑', async () => {
    const { w } = await mountView(AdminCoachRunsView, {
      ...RUNS_OK(),
      'GET /api/admin/coach/runs': { body: [run({ id: 5, status: 'running', finishedAt: null, durationMs: null })] }
    })
    expect((w.get('[data-testid="run-start"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(w.find('[data-testid="run-rerun"]').exists()).toBe(false)
  })
})

describe('資料可行性矩陣', () => {
  const beh = (key: string, label: string, level: string, cells: Record<string, [string, number, number]>) => ({
    key, label, level, requires: ['f_user'], note: key === 'result_verification' ? '無法判定測試是否通過' : '',
    sources: Object.fromEntries(
      ['claude-code', 'codex', 'gemini', 'copilot'].map((s) => {
        const [st, o, t] = cells[s] ?? ['no', 0, 0]
        return [s, { static: st, observable: o, total: t, coverage: t ? o / t : null }]
      })
    )
  })
  const OVERVIEW = {
    run: run(), params: { coverage_threshold: 0.5, min_tasks: 5 },
    sources: ['claude-code', 'codex', 'gemini', 'copilot'], tasksBySource: { 'claude-code': 10, codex: 2 }, usersBySource: {},
    legend: { yes: '可偵測', partial: '部分', no: '不可' },
    behaviors: [
      beh('skill_invocation', 'Skill 呼叫', 'A', { 'claude-code': ['yes', 9, 10], codex: ['yes', 1, 2] }),
      beh('result_verification', '結果驗證', 'B', { 'claude-code': ['partial', 3, 10], codex: ['partial', 0, 2] })
    ]
  }

  it('顯示靜態判斷、層級與實際 coverage；沒有任務的來源顯示「—」而不是 0%', async () => {
    const { w } = await mountView(AdminCoachFeasibilityView, { 'GET /api/admin/coach/feasibility': { body: OVERVIEW } })
    expect(w.findAll('[data-testid="matrix"] tbody tr')).toHaveLength(2)
    const c = w.get('[data-testid="cell-skill_invocation-claude-code"]').text()
    expect(c).toContain('✅')
    expect(c).toContain('90%')
    const v = w.get('[data-testid="cell-result_verification-claude-code"]').text()
    expect(v).toContain('⚠️')
    expect(v).toContain('30%')
    const cop = w.get('[data-testid="cell-skill_invocation-copilot"]').text()
    expect(cop).toContain('❌')
    expect(cop).toContain('—')
    expect(cop).not.toContain('0%')
    expect(w.get('[data-testid="row-result_verification"]').text()).toContain('B 規則＋LLM')
    expect(w.get('[data-testid="row-result_verification"]').text()).toContain('無法判定測試是否通過')
    expect(w.get('[data-testid="run-info"]').text()).toContain('批次 #3')
    // 低於門檻 (30% < 50%) 標紅；達標不標
    expect(w.get('[data-testid="cell-result_verification-claude-code"] .cov').classes()).toContain('low')
    expect(w.get('[data-testid="cell-skill_invocation-claude-code"] .cov').classes()).not.toContain('low')
  })

  it('資料類別：完整度類偏低標「資料不足」；能力類只說觀察到與否，不標資料不足', async () => {
    const cell = (kind: string, status: string, st: string, o: number, t: number) => ({
      category: 'x', label: 'x', kind, observableSessions: o, totalSessions: t, coverage: t ? o / t : null, status, staticDetectability: st, note: ''
    })
    const cats = [
      { key: 'usage', label: '用量（Token）', kind: 'completeness', note: 'Gemini 無 token', sources: {
        'claude-code': cell('completeness', 'sufficient', 'yes', 9, 10), codex: cell('completeness', 'insufficient', 'yes', 1, 10),
        gemini: cell('completeness', 'unavailable', 'no', 0, 5), copilot: cell('completeness', 'none', 'no', 0, 0) } },
      { key: 'skill', label: 'Skill 呼叫', kind: 'capability', note: '', sources: {
        'claude-code': cell('capability', 'observed', 'yes', 1, 10), codex: cell('capability', 'not_observed', 'partial', 0, 10),
        gemini: cell('capability', 'not_observed', 'partial', 0, 5), copilot: cell('capability', 'none', 'no', 0, 0) } }
    ]
    const { w } = await mountView(AdminCoachFeasibilityView, { 'GET /api/admin/coach/feasibility': { body: { ...OVERVIEW, dataCategories: cats } } })
    expect(w.findAll('[data-testid="category-matrix"] tbody tr')).toHaveLength(2)
    expect(w.get('[data-testid="cat-cell-usage-codex"]').text()).toContain('資料不足')
    expect(w.get('[data-testid="cat-cell-usage-codex"] .cov').classes()).toContain('low')
    expect(w.get('[data-testid="cat-cell-usage-gemini"]').text()).toContain('來源不支援')
    expect(w.get('[data-testid="cat-cell-skill-claude-code"]').text()).toContain('本期有觀察到')
    // 能力類即使 0% 也不得出現「資料不足」，也不標紅
    const skillCodex = w.get('[data-testid="cat-cell-skill-codex"]')
    expect(skillCodex.text()).toContain('本期未觀察到')
    expect(skillCodex.text()).not.toContain('資料不足')
    expect(skillCodex.get('.cov').classes()).not.toContain('low')
    expect(w.get('[data-testid="data-categories"]').text()).toContain('不會用來扣分')
  })

  it('尚未執行批次時只顯示靜態判斷並提示', async () => {
    const { w } = await mountView(AdminCoachFeasibilityView, { 'GET /api/admin/coach/feasibility': { body: { ...OVERVIEW, run: null, tasksBySource: {} } } })
    expect(w.get('[data-testid="run-info"]').text()).toContain('尚未執行過分析批次')
  })

  it('載入失敗顯示訊息', async () => {
    const { w } = await mountView(AdminCoachFeasibilityView, { 'GET /api/admin/coach/feasibility': { status: 500, body: { detail: '壞了' } } })
    expect(w.get('[data-testid="load-error"]').text()).toContain('壞了')
  })
})

describe('新增路由權限', () => {
  it('一般使用者不得進入批次與可行性畫面；管理者可進入', async () => {
    mockFetch({})
    for (const [path, name] of [['/admin/coach-runs', 'admin-coach-runs'], ['/admin/coach-feasibility', 'admin-coach-feasibility']] as const) {
      currentUser.value = USER
      const r1 = makeRouter()
      await r1.push(path)
      expect(r1.currentRoute.value.name).toBe('today')
      currentUser.value = ADMIN
      const r2 = makeRouter()
      await r2.push(path)
      expect(r2.currentRoute.value.name).toBe(name)
    }
  })
})
