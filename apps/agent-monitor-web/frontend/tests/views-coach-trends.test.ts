import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import AdminCoachRunsView from '../src/app/views/AdminCoachRunsView.vue'
import CoachDashboardView from '../src/app/views/CoachDashboardView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'

const mounted: VueWrapper[] = []
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()))
beforeEach(() => resetSession())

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

const PERIOD = { from: '2026-10-03T00:00:00Z', to: '2026-11-04T00:00:00Z' }
const pt = (month: string, value: number | null, o: Record<string, unknown> = {}) => ({ month, ruleVersion: 1, value, status: value === null ? 'insufficient' : 'ok', coverage: 0.8, comparableWithPrevious: null, delta: null, coverageShift: false, note: null, ...o })
const EVOLUTION = {
  key: 'behavior_evolution', title: 'Behavior Evolution', period: PERIOD, coverage: null, insufficient: null, available: true, months: 2,
  labels: { thinking: 'Thinking', planning: 'Planning', execution: 'Execution', verification: 'Verification', collaboration: 'Collaboration' },
  series: {
    thinking: [pt('2026-08', null), pt('2026-09', null)],
    planning: [pt('2026-08', null), pt('2026-09', null)],
    execution: [pt('2026-08', null), pt('2026-09', null)],
    verification: [pt('2026-08', null), pt('2026-09', null)],
    collaboration: [pt('2026-08', 45), pt('2026-09', 60, { comparableWithPrevious: true, delta: 15 })]
  },
  answers: [
    { key: 'understands_agent', question: '是否越來越懂得使用 Agent？', state: 'improving', text: 'Agent Collaboration 分數由 45.0（2026-08）變為 60.0（2026-09）：朝期望的方向變化。' },
    { key: 'less_rework', question: '是否減少返工？', state: 'insufficient', text: '快照不足 2 個月，目前無法回答。' }
  ],
  notes: ['分數尚未校準；趨勢只描述數值變化，不代表能力高低。']
}
const DASH = (evo: Record<string, unknown>) => ({
  subjectCode: 'U-1', hasData: true, note: null,
  meta: { simulated: false, period: PERIOD, run: { id: 3, startedAt: '2026-11-02T10:00:00Z' }, ruleVersion: 2, calibration: 'uncalibrated', disclaimer: '不得單獨作為考核' },
  blocks: [{ key: 'behavior_evolution', title: 'x', period: PERIOD, coverage: null, insufficient: null, ...evo }]
})

describe('Behavior Evolution 區塊', () => {
  beforeEach(() => {
    currentUser.value = USER
    sessionChecked.value = true
  })

  it('有快照：顯示四個成長問題的回答、每月數值與變化；資料不足明確標示', async () => {
    const { w } = await mountView(CoachDashboardView, { 'GET /api/coach/me/dashboard': { body: DASH(EVOLUTION) }, 'GET /api/coach/env': { body: { simulated: false } } })
    expect(w.get('[data-testid="answer-understands_agent"]').attributes('data-state')).toBe('improving')
    expect(w.get('[data-testid="answer-understands_agent"]').text()).toContain('45.0')
    expect(w.get('[data-testid="answer-less_rework"]').text()).toContain('資料不足')
    const table = w.get('[data-testid="evolution-table"]').text()
    expect(table).toContain('2026-08')
    expect(table).toContain('2026-09')
    expect(table).toContain('+15')
    expect(w.get('[data-testid="block-behavior_evolution"]').text()).toContain('不代表能力高低')
  })

  it('覆蓋率變動與版本不同的備註會顯示在該月儲存格', async () => {
    const evo = JSON.parse(JSON.stringify(EVOLUTION))
    evo.series.collaboration[1] = pt('2026-09', 80, { comparableWithPrevious: false, note: '規則或公式版本不同，不可直接比較' })
    const { w } = await mountView(CoachDashboardView, { 'GET /api/coach/me/dashboard': { body: DASH(evo) }, 'GET /api/coach/env': { body: { simulated: false } } })
    expect(w.get('[data-testid="evolution-table"]').text()).toContain('不可直接比較')
  })

  it('沒有快照：只顯示說明，沒有表格', async () => {
    const { w } = await mountView(CoachDashboardView, {
      'GET /api/coach/me/dashboard': { body: DASH({ available: false, insufficient: '尚無歷史快照（月度快照於成長趨勢功能啟用後才會累積）' }) },
      'GET /api/coach/env': { body: { simulated: false } }
    })
    expect(w.get('[data-testid="evolution"]').text()).toContain('尚無歷史快照')
    expect(w.find('[data-testid="evolution-table"]').exists()).toBe(false)
  })
})

describe('月度快照與 KPI（管理員）', () => {
  beforeEach(() => {
    currentUser.value = ADMIN
    sessionChecked.value = true
  })
  const base = (): Record<string, Handler> => ({
    'GET /api/admin/coach/runs': { body: [{ id: 5, trigger: 'snapshot', triggeredBy: 'admin', periodFrom: '2026-09-01T00:00:00Z', periodTo: '2026-10-01T00:00:00Z', ruleSetId: 1, ruleVersion: 1, status: 'succeeded', error: null, stats: {}, startedAt: '2026-11-02T13:00:00Z', finishedAt: null, durationMs: 50, rerunOf: null }] },
    'GET /api/admin/coach/schedule': { body: { enabled: true, hour: 3, timezone: 'Asia/Taipei', schedulerRunning: false } },
    'GET /api/admin/coach/data-volume': { body: {} },
    'GET /api/admin/coach/snapshots': { body: [{ month: '2026-09', ruleVersion: 1, users: 3, createdAt: '2026-11-02T13:00:00Z', createdBy: 'system' }] },
    'GET /api/admin/coach/kpi': { body: { run: { id: 3 }, users: 3, note: '這是依目前資料與環境的量測，不是正式試行的驗收結果', kpis: [
      { key: 'agents', label: '支援的 Agent 來源', target: 3, actual: 1, met: false, denominator: null, note: 'claude-code' },
      { key: 'traceability', label: '證據可追溯率', target: 0.95, actual: 1, met: true, denominator: 42, note: '' }] } }
  })

  it('批次紀錄把 snapshot 觸發顯示為「月度快照」，並列出快照與 KPI（不誇大）', async () => {
    const { w } = await mountView(AdminCoachRunsView, base())
    expect(w.get('[data-testid="run-table"]').text()).toContain('月度快照')
    expect(w.get('[data-testid="snapshot-table"]').text()).toContain('2026-09')
    expect(w.get('[data-testid="kpi-note"]').text()).toContain('不是正式試行')
    expect(w.get('[data-testid="kpi-agents"]').text()).toContain('未達標')
    expect(w.get('[data-testid="kpi-traceability"]').text()).toContain('達標')
    expect(w.get('[data-testid="kpi-traceability"]').text()).toContain('分母 42')
  })

  it('建立快照：格式錯誤不送出；成功顯示新增與略過數量', async () => {
    const { w, f } = await mountView(AdminCoachRunsView, { ...base(), 'POST /api/admin/coach/snapshots': { status: 201, body: { month: '2026-09', users: 3, created: 0, skippedExisting: 3 } } })
    await w.get('[data-testid="snapshot-form"]').trigger('submit')
    expect(w.get('[data-testid="action-error"]').text()).toContain('YYYY-MM')
    expect(f.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    await w.get('[data-testid="snapshot-month"]').setValue('2026-09')
    await w.get('[data-testid="snapshot-form"]').trigger('submit')
    await flushPromises()
    expect(f.calls.find((c) => c.method === 'POST')?.body).toEqual({ month: '2026-09' })
    expect(w.get('[data-testid="notice"]').text()).toContain('已存在略過 3')
  })

  it('快照／KPI 載入失敗不影響批次管理', async () => {
    const r = base()
    delete r['GET /api/admin/coach/snapshots']
    delete r['GET /api/admin/coach/kpi']
    const { w } = await mountView(AdminCoachRunsView, r)
    expect(w.find('[data-testid="load-error"]').exists()).toBe(false)
    expect(w.get('[data-testid="run-table"]').exists()).toBe(true)
    expect(w.get('[data-testid="snapshot-empty"]').exists()).toBe(true)
  })
})
