import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import CoachDashboardView from '../src/app/views/CoachDashboardView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'

const CARDS = ['collaboration_score', 'thinking', 'working', 'agent_collaboration', 'improvement_coach', 'behavior_evolution']
const OTHERS = ['evidence_explorer', 'observability_coverage']

const mounted: VueWrapper[] = []
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})
beforeEach(() => {
  resetSession()
  currentUser.value = USER
  sessionChecked.value = true
})

const PERIOD = { from: '2026-10-03T00:00:00Z', to: '2026-11-04T00:00:00Z' }
const blk = (key: string, o: Record<string, unknown> = {}) => ({ key, title: key, period: PERIOD, coverage: null, insufficient: null, ...o })
const DASH = () => ({
  subjectCode: 'U-3f9a1c07be', hasData: true, note: null,
  meta: { simulated: false, period: PERIOD, run: { id: 3, startedAt: '2026-11-02T10:00:00Z' }, ruleVersion: 2, calibration: 'uncalibrated', disclaimer: '不得單獨作為考核' },
  blocks: [
    blk('collaboration_score', { overall: 72.5, status: 'ok', maturity: { status: 'ok', level: 'L3', name: 'Advanced User' }, workMode: { label: '對話與工具並用' }, tendencies: [] }),
    blk('thinking', { score: 68, status: 'ok', tasks: 12, coverage: 0.9, components: [] }),
    blk('working', { score: null, status: 'insufficient', tasks: 12, coverage: 0.2, insufficient: '有效覆蓋率 20% 低於門檻 50%', components: [] }),
    blk('agent_collaboration', { score: 60, status: 'ok', coverage: 0.8, components: [], strategy: { agentDistribution: [] } }),
    blk('improvement_coach', { top: [], planProgress: { done: 1, total: 3 }, notEvaluated: [], insufficient: '資料不足', skillRoadmap: [] }),
    blk('behavior_evolution', { available: false, insufficient: '尚無歷史快照' }),
    blk('evidence_explorer', { total: 42, byBehavior: [], link: '/coach/evidence' }),
    blk('observability_coverage', { sources: [], params: { coverage_threshold: 0.5, min_tasks: 5 }, dimensionCoverage: { thinking: 0.9, working: 0.2, collaboration: 0.8 } })
  ]
})
const ok = (points: string[]) => ({ state: 'ok', points, createdAt: '2026-11-11T13:00:00Z', runId: 7, reportRunId: 3, ruleVersion: 2 })
const AI = (cards: Record<string, unknown> = {}) => ({
  subjectCode: 'U-3f9a1c07be', notice: '以下為 AI 依協作總覽當時內容產生的改善建議，僅供參考；分數尚未校準，不得單獨作為考核依據。', calibration: 'uncalibrated', running: false,
  cards: {
    collaboration_score: ok(['觀察到總分 72.5，成熟度為 L3', '建議持續保持規劃習慣', '可再提高驗證比率']),
    thinking: ok(['觀察到思考分數 68', '問題拆解比率可再提升', '建議先定義問題再下指令']),
    working: { state: 'failed', reason: '資料不足：六張卡片都沒有足夠的資料可分析', createdAt: '2026-11-11T13:00:00Z', runId: 7, reportRunId: 3, ruleVersion: 2 },
    agent_collaboration: { state: 'running', reason: 'AI 分析執行中，完成後會顯示在這裡' },
    improvement_coach: { state: 'none', reason: '尚未對這位使用者執行過協作總覽 AI 分析' },
    behavior_evolution: ok(['資料不足：尚無月度快照，需累積至少兩個月']),
    ...cards
  }
})

async function mountView(routes: Record<string, Handler>) {
  const f = mockFetch(routes)
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(CoachDashboardView, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return { w, f }
}
const dialog = () => document.body.querySelector('[data-testid="analysis-dialog"]') as HTMLElement | null
const text = (id: string) => document.body.querySelector(`[data-testid="${id}"]`)?.textContent ?? ''
const ROUTES = (ai: unknown = AI()): Record<string, Handler> => ({
  'GET /api/coach/me/dashboard': { body: DASH() },
  'GET /api/coach/me/ai-analysis': typeof ai === 'function' ? (ai as () => { status: number; body: unknown }) : { body: ai }
})

describe('協作總覽：分析結果 icon（個人模式）', () => {
  it('六張卡片的標題內，分析結果 icon 在說明 icon 的右邊；其他卡片沒有', async () => {
    const { w } = await mountView(ROUTES())
    for (const k of CARDS) {
      const h3 = w.get(`[data-testid="block-${k}"] > h3`)
      const info = h3.get(`[data-testid="info-${k}"]`)
      const res = h3.get(`[data-testid="analysis-${k}"]`)
      expect(res.attributes('aria-label'), k).toContain('分析結果')
      expect(res.attributes('aria-haspopup'), k).toBe('dialog')
      // DOM 順序：info 在前、分析結果在後（＝分析結果在右邊）
      expect(info.element.compareDocumentPosition(res.element) & Node.DOCUMENT_POSITION_FOLLOWING, k).toBeTruthy()
      expect(info.element.nextElementSibling, k).toBe(res.element)
    }
    for (const k of OTHERS) expect(w.find(`[data-testid="analysis-${k}"]`).exists(), k).toBe(false)
    expect(w.findAll('.analysis-btn')).toHaveLength(6)
  })

  it('點開顯示該卡片的最新意見、產生時間與批次／規則版本，以及不得作為考核依據的提示', async () => {
    const { w } = await mountView(ROUTES())
    await w.get('[data-testid="analysis-thinking"]').trigger('click')
    expect(dialog()!.getAttribute('role')).toBe('dialog')
    expect(dialog()!.getAttribute('aria-modal')).toBe('true')
    expect(text('analysis-points')).toContain('問題拆解比率可再提升')
    expect(document.body.querySelectorAll('[data-testid="analysis-points"] li')).toHaveLength(3)
    expect(text('analysis-stamp')).toContain('產生時間')
    expect(text('analysis-stamp')).toContain('批次 #3（規則 v2）')
    expect(text('analysis-notice')).toContain('不得單獨作為考核依據')
    expect(dialog()!.textContent).not.toContain('總分 72.5')   // 只顯示該卡片自己的意見
  })

  it('各狀態點開顯示原因：失敗／資料不足、分析中、尚無結果', async () => {
    const { w } = await mountView(ROUTES())
    await w.get('[data-testid="analysis-working"]').trigger('click')
    expect(text('analysis-state')).toContain('沒有分析結果')
    expect(text('analysis-reason')).toContain('資料不足')
    expect(text('analysis-card-note')).toContain('有效覆蓋率 20% 低於門檻 50%')    // 卡片當時的資料狀況
    ;(document.body.querySelector('[data-testid="analysis-close"]') as HTMLElement).click()
    await flushPromises()
    expect(dialog()).toBeNull()
    await w.get('[data-testid="analysis-agent_collaboration"]').trigger('click')
    expect(text('analysis-state')).toContain('執行中')
    expect(text('analysis-reason')).toContain('完成後會顯示')
    ;(document.body.querySelector('[data-testid="analysis-close"]') as HTMLElement).click()
    await flushPromises()
    await w.get('[data-testid="analysis-improvement_coach"]').trigger('click')
    expect(text('analysis-state')).toContain('尚無分析結果')
    expect(text('analysis-reason')).toContain('尚未')
  })

  it('卡片分數為 null 但 AI 有給意見時，仍顯示意見並註明資料狀況', async () => {
    const { w } = await mountView(ROUTES(AI({ working: ok(['資料不足：有效覆蓋率僅 20%，先補齊資料再評估']) })))
    await w.get('[data-testid="analysis-working"]').trigger('click')
    expect(text('analysis-points')).toContain('有效覆蓋率僅 20%')
    expect(text('analysis-card-note')).toContain('有效覆蓋率 20% 低於門檻 50%')
  })

  it('分析結果取不到（API 失敗）：dashboard 照常顯示，icon 仍在，點開說明目前無法取得', async () => {
    const { w } = await mountView({ 'GET /api/coach/me/dashboard': { body: DASH() } })   // ai-analysis 未對應 → 404
    expect(w.get('[data-testid="overall"]').text()).toBe('72.5')
    expect(w.find('[data-testid="load-error"]').exists()).toBe(false)
    await w.get('[data-testid="analysis-thinking"]').trigger('click')
    expect(text('analysis-reason')).toContain('目前無法取得分析結果')
  })

  it('可用關閉鈕、ESC、點背景關閉；一次只開一個', async () => {
    const { w } = await mountView(ROUTES())
    await w.get('[data-testid="analysis-thinking"]').trigger('click')
    expect(document.body.querySelectorAll('[data-testid="analysis-dialog"]')).toHaveLength(1)
    document.body.querySelector('[data-testid="analysis-backdrop"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(dialog()).toBeNull()
    await w.get('[data-testid="analysis-thinking"]').trigger('click')
    ;(document.body.querySelector('[data-testid="analysis-backdrop"]') as HTMLElement).click()
    await flushPromises()
    expect(dialog()).toBeNull()
  })

  it('說明 icon 仍可獨立使用，不受分析結果 icon 影響', async () => {
    const { w } = await mountView(ROUTES())
    await w.get('[data-testid="info-thinking"]').trigger('click')
    expect(document.body.querySelector('[data-testid="card-info-dialog"]')).not.toBeNull()
    expect(dialog()).toBeNull()
  })
})

describe('協作總覽：管理員與團隊／全體模式', () => {
  it('管理員選擇使用者後以該使用者代號讀取分析結果（subjects/{id}）', async () => {
    currentUser.value = ADMIN
    const { w, f } = await mountView({
      'GET /api/admin/users': { body: [{ id: 2, account: 'alice', displayName: 'Alice', role: 'user', isActive: true, machines: [] }] },
      'GET /api/admin/coach/teams': { body: [] },
      'GET /api/coach/subjects/2/dashboard': { body: DASH() },
      'GET /api/coach/subjects/2/ai-analysis': { body: AI() }
    })
    await w.get('[data-testid="subject-select"]').setValue('2')
    await w.get('[data-testid="subject-select"]').trigger('change')
    await flushPromises()
    expect(f.calls.some((c) => c.url === '/api/coach/subjects/2/ai-analysis')).toBe(true)
    expect(w.find('[data-testid="analysis-thinking"]').exists()).toBe(true)
  })

  it('團隊／全體模式不顯示分析結果 icon，也不讀取分析結果', async () => {
    currentUser.value = ADMIN
    const { w, f } = await mountView({
      'GET /api/admin/users': { body: [] },
      'GET /api/admin/coach/teams': { body: [] },
      'GET /api/admin/coach/dashboard': { body: { meta: { type: 'organization', simulated: false, period: PERIOD, run: { id: 3, startedAt: 'x' }, ruleVersion: 2, calibration: 'uncalibrated', disclaimer: 'd' }, minTeamSize: 3, aggregate: { members: 1, withData: 0, suppressed: true }, evolution: { available: false } } }
    })
    await w.get('[data-testid="mode-organization"]').trigger('click')
    await flushPromises()
    expect(w.findAll('.analysis-btn')).toHaveLength(0)
    expect(f.calls.some((c) => c.url.includes('ai-analysis'))).toBe(false)
  })
})
