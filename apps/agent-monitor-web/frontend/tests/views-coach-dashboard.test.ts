import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import CoachDashboardView from '../src/app/views/CoachDashboardView.vue'
import CoachReportsView from '../src/app/views/CoachReportsView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'
import * as fx from './fixtures-admin'

const mounted: VueWrapper[] = []
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()))
beforeEach(() => {
  resetSession()
  currentUser.value = USER
  sessionChecked.value = true
})

const PERIOD = { from: '2026-10-03T00:00:00Z', to: '2026-11-04T00:00:00Z' }
const blk = (key: string, o: Record<string, unknown> = {}) => ({ key, title: key, period: PERIOD, coverage: null, insufficient: null, ...o })
const DASH = (o: Record<string, unknown> = {}, simulated = false) => ({
  subjectCode: 'U-3f9a1c07be', hasData: true, note: null,
  meta: { simulated, period: PERIOD, run: { id: 3, startedAt: '2026-11-02T10:00:00Z' }, ruleVersion: 2, calibration: 'uncalibrated', disclaimer: '分數是依可觀察的互動紀錄推得的暫行指標，不得單獨作為考核…' },
  blocks: [
    blk('collaboration_score', { overall: 72.5, status: 'ok', maturity: { status: 'ok', level: 'L3', name: 'Advanced User' }, workMode: { label: '對話與工具並用' },
         tendencies: [{ key: 'planner', label: 'Planner（規劃型）', level: '高' }, { key: 'reviewer', label: 'Reviewer（品質檢查型）', level: null }] }),
    blk('thinking', { score: 68, status: 'ok', tasks: 12, coverage: 0.9, components: [{ behavior: 'problem_definition', rate: 0.8, target: 0.7, subScore: 100 }] }),
    blk('working', { score: null, status: 'insufficient', tasks: 12, coverage: 0.2, insufficient: '有效覆蓋率 20% 低於門檻 50%（多數行為尚無可靠的偵測；B／C 層行為需要 LLM 判讀）', components: [] }),
    blk('agent_collaboration', { score: 60, status: 'ok', coverage: 0.8, components: [], strategy: { agentDistribution: [{ source: 'claude-code', tasks: 8, share: 0.67 }, { source: 'codex', tasks: 4, share: 0.33 }] } }),
    blk('improvement_coach', { top: [{ area: 'task_planning', label: '任務規劃', priority: 'high', observation: '在 10 個適用任務中…' }], planProgress: { done: 1, total: 3 }, notEvaluated: [{ label: '結果驗證' }], skillRoadmap: [] }),
    blk('behavior_evolution', { available: false, insufficient: '尚無歷史快照（月度快照於成長趨勢功能啟用後才會累積）' }),
    blk('evidence_explorer', { total: 42, byBehavior: [], link: '/coach/evidence' }),
    blk('observability_coverage', { sources: [{ source: 'claude-code', tasks: 8, dataCategories: [{ category: 'usage', label: '用量（Token）', kind: 'completeness', coverage: 0.9, status: 'sufficient', total: 8 }, { category: 'skill', label: 'Skill 呼叫', kind: 'capability', coverage: 0, status: 'not_observed', total: 8 }] }], params: { coverage_threshold: 0.5, min_tasks: 5 }, dimensionCoverage: { thinking: 0.9, working: 0.2, collaboration: 0.8 } })
  ], ...o
})
const GROUP = (o: Record<string, unknown> = {}) => ({
  meta: { type: 'team', simulated: false, period: PERIOD, run: { id: 3, startedAt: 'x' }, ruleVersion: 2, calibration: 'uncalibrated', disclaimer: '不得單獨作為考核' },
  team: { id: 1, name: '研發一組', asOf: '2026-11-02' }, minTeamSize: 3,
  aggregate: {
    members: 4, withData: 3, suppressed: false,
    dimensions: { thinking: { label: '思考模式', scored: 3, insufficient: 0, mean: 66.5, median: 67, distribution: { '0–39': '少於 2', '60–74': 3 }, meanCoverage: 0.9 } },
    maturity: { L2: '少於 2', L3: 2 }, tendencies: {}, recommendationAreas: [{ area: 'task_planning', label: '任務規劃', members: 2 }], tasksBySource: { 'claude-code': 20 }
  }, evolution: { available: false }, ...o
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

describe('協作總覽（個人）', () => {
  it('八個區塊都在，各自標示資料期間／覆蓋率；有分數就顯示分數', async () => {
    const { w } = await mountView(CoachDashboardView, { 'GET /api/coach/me/dashboard': { body: DASH() } })
    for (const k of ['collaboration_score', 'thinking', 'working', 'agent_collaboration', 'improvement_coach', 'behavior_evolution', 'evidence_explorer', 'observability_coverage']) {
      expect(w.find(`[data-testid="block-${k}"]`).exists(), k).toBe(true)
    }
    expect(w.get('[data-testid="overall"]').text()).toBe('72.5')
    expect(w.get('[data-testid="maturity"]').text()).toContain('L3')
    expect(w.get('[data-testid="block-thinking"]').text()).toContain('68')
    expect(w.get('[data-testid="block-thinking"]').text()).toContain('有效覆蓋率 90%')
    expect(w.get('[data-testid="meta"]').text()).toContain('資料期間 2026-10-03')
    // 「尚未校準」改為 icon：預設不佔文字空間，點選後才顯示警語，再點一次關閉
    expect(w.get('[data-testid="meta"]').text()).not.toContain('尚未校準')
    expect(w.find('[data-testid="calibration-tip-text"]').exists()).toBe(false)
    await w.get('[data-testid="calibration-tip"]').trigger('click')
    expect(w.get('[data-testid="calibration-tip-text"]').text()).toContain('尚未校準')
    expect(w.get('[data-testid="calibration-tip-text"]').text()).toContain('不得單獨作為考核')
    await w.get('[data-testid="calibration-tip"]').trigger('click')
    expect(w.find('[data-testid="calibration-tip-text"]').exists()).toBe(false)
    expect(w.get('[data-testid="block-observability_coverage"]').text()).toContain('低於門檻只顯示「資料不足」')
    // 資料類別：完整度類顯示比例；能力類未觀察到不顯示比例也不是「資料不足」
    expect(w.get('[data-testid="cat-claude-code-usage"]').text()).toContain('資料充足（90%）')
    const skill = w.get('[data-testid="cat-claude-code-skill"]').text()
    expect(skill).toContain('本期未觀察到')
    expect(skill).not.toContain('資料不足')
    expect(skill).not.toContain('%')
    expect(w.get('[data-testid="disclaimer"]').text()).toContain('不得單獨作為考核')
  })

  it('資料不足的區塊顯示原因而不是 0 分；成長趨勢顯示「尚無歷史快照」', async () => {
    const { w } = await mountView(CoachDashboardView, { 'GET /api/coach/me/dashboard': { body: DASH() } })
    const working = w.get('[data-testid="block-working"]')
    expect(working.text()).toContain('資料不足')
    expect(working.get('[data-testid="reason"]').text()).toContain('LLM')
    expect(working.text()).not.toMatch(/\b0\b.*分/)
    expect(w.get('[data-testid="evolution"]').text()).toContain('尚無歷史快照')
  })

  it('整體分數與成熟度不足時：顯示原因、不評等', async () => {
    const d = DASH()
    d.blocks[0] = blk('collaboration_score', { overall: null, status: 'insufficient', maturity: { status: 'insufficient', reason: '只有 1/3 個維度有足夠資料' }, workMode: null, tendencies: [], insufficient: '只有 1/3 個維度有足夠資料（至少需要 2 個），不產生整體分數' })
    const { w } = await mountView(CoachDashboardView, { 'GET /api/coach/me/dashboard': { body: d } })
    expect(w.get('[data-testid="overall"]').text()).toBe('資料不足')
    expect(w.get('[data-testid="overall-reason"]').text()).toContain('不產生整體分數')
    expect(w.get('[data-testid="maturity"]').text()).toContain('不評等')
  })

  it('模擬資料明確標示', async () => {
    const { w } = await mountView(CoachDashboardView, { 'GET /api/coach/me/dashboard': { body: DASH({}, true) } })
    expect(w.get('[data-testid="simulated"]').text()).toContain('模擬資料')
  })

  it('沒有資料的使用者：顯示說明；載入失敗顯示訊息', async () => {
    const { w } = await mountView(CoachDashboardView, { 'GET /api/coach/me/dashboard': { body: DASH({ hasData: false, note: '這位使用者在此批次沒有可分析的任務' }) } })
    expect(w.get('[data-testid="note"]').text()).toContain('沒有可分析的任務')
    const bad = await mountView(CoachDashboardView, { 'GET /api/coach/me/dashboard': { status: 500, body: { detail: '壞了' } } })
    expect(bad.w.get('[data-testid="load-error"]').text()).toContain('壞了')
  })

  it('一般使用者沒有切換器；可以產生自己的報告', async () => {
    const { w, f } = await mountView(CoachDashboardView, { 'GET /api/coach/me/dashboard': { body: DASH() }, 'POST /api/coach/me/reports': { status: 201, body: { id: 9 } } })
    expect(w.find('[data-testid="switcher"]').exists()).toBe(false)
    await w.get('[data-testid="make-report"]').trigger('click')
    await flushPromises()
    expect(f.calls.some((c) => c.method === 'POST' && c.url === '/api/coach/me/reports')).toBe(true)
    expect(w.get('[data-testid="notice"]').text()).toContain('報告 #9')
  })
})

describe('協作總覽（管理員）', () => {
  beforeEach(() => {
    currentUser.value = ADMIN
  })
  const ADMIN_ROUTES = (): Record<string, Handler> => ({
    'GET /api/admin/users': { body: [fx.adminRow(), fx.adminUser()] },
    'GET /api/admin/coach/teams': { body: [{ id: 1, name: '研發一組', description: '', isActive: true, createdAt: 'x', currentMembers: 4, totalMemberships: 4 }] },
    'GET /api/coach/subjects/2/dashboard': { body: DASH() },
    'GET /api/admin/coach/dashboard': { body: GROUP() }
  })

  it('先選擇才查詢；使用者／團隊／全體可切換', async () => {
    const { w, f } = await mountView(CoachDashboardView, ADMIN_ROUTES())
    expect(w.get('[data-testid="pick-hint"]').exists()).toBe(true)
    expect(f.calls.some((c) => (c.url.startsWith('/api/coach/') && c.url !== '/api/coach/env') || c.url.startsWith('/api/admin/coach/dashboard'))).toBe(false)   // 只有環境旗標（模擬）可在選擇前查詢
    await w.get('[data-testid="subject-select"]').setValue('2')
    await flushPromises()
    expect(w.find('[data-testid="block-thinking"]').exists()).toBe(true)
    await w.get('[data-testid="mode-team"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="pick-hint"]').text()).toContain('團隊')
    await w.get('[data-testid="team-select"]').setValue('1')
    await flushPromises()
    const q = new URL(f.calls.filter((c) => c.url.startsWith('/api/admin/coach/dashboard')).at(-1)!.url, 'http://x').searchParams
    expect(q.get('scope')).toBe('team')
    expect(q.get('teamId')).toBe('1')
    expect(w.get('[data-testid="team-name"]').text()).toContain('研發一組')
    expect(w.get('[data-testid="headcount"]').text()).toContain('成員 4 人，有資料 3 人')
    expect(w.get('[data-testid="aggregate"]').text()).toContain('66.5')
    expect(w.get('[data-testid="aggregate"]').text()).toContain('少於 2')                       // 小格子被遮蔽
    expect(w.get('[data-testid="maturity-dist"]').text()).toContain('L2：少於 2')
    expect(w.text()).not.toContain('U-3f9a')                                                      // 團隊畫面沒有個人代號
  })

  it('人數不足的團隊只顯示人數與說明，不顯示任何彙總', async () => {
    const small = GROUP({ aggregate: { members: 2, withData: 2, suppressed: true }, note: '有資料的人數 2 少於 3 人，為避免辨識個人，不顯示任何彙總值。' })
    const { w } = await mountView(CoachDashboardView, { ...ADMIN_ROUTES(), 'GET /api/admin/coach/dashboard': { body: small } })
    await w.get('[data-testid="mode-team"]').trigger('click')
    await w.get('[data-testid="team-select"]').setValue('1')
    await flushPromises()
    expect(w.get('[data-testid="suppressed"]').text()).toContain('不顯示任何彙總值')
    expect(w.find('[data-testid="aggregate"]').exists()).toBe(false)
  })

  it('全體不需要選擇就查詢；管理員可以為所選對象產生報告', async () => {
    const { w, f } = await mountView(CoachDashboardView, { ...ADMIN_ROUTES(), 'POST /api/admin/coach/reports': { status: 201, body: { id: 5 } } })
    await w.get('[data-testid="mode-organization"]').trigger('click')
    await flushPromises()
    expect(new URL(f.calls.filter((c) => c.url.startsWith('/api/admin/coach/dashboard')).at(-1)!.url, 'http://x').searchParams.get('scope')).toBe('organization')
    await w.get('[data-testid="make-report"]').trigger('click')
    await flushPromises()
    expect(f.calls.find((c) => c.method === 'POST')!.body).toEqual({ type: 'organization' })
  })
})

describe('報告', () => {
  const R = (o: Record<string, unknown> = {}) => ({
    id: 7, type: 'individual', subjectCode: 'U-3f9a1c07be', teamId: null, runId: 3, periodFrom: '2026-10-03T00:00:00Z', periodTo: '2026-11-04T00:00:00Z', ruleVersion: 2,
    generatedAt: '2026-11-02T10:00:00Z', generatedBy: 'alice', simulated: false, contentHash: 'abc123def4567890', ...o
  })

  it('列出報告與匯出連結（列印版、Markdown、JSON）；模擬報告有標籤', async () => {
    const { w } = await mountView(CoachReportsView, { 'GET /api/coach/me/reports': { body: { reports: [R(), R({ id: 8, simulated: true })] } } })
    expect(w.findAll('[data-testid="report-table"] tbody tr')).toHaveLength(2)
    const row = w.get('[data-testid="report-7"]')
    expect(row.get('[data-testid="export-html"]').attributes('href')).toBe('/api/coach/reports/7/export?format=html')
    expect(row.get('[data-testid="export-md"]').attributes('href')).toBe('/api/coach/reports/7/export?format=md')
    expect(row.get('[data-testid="export-json"]').attributes('href')).toBe('/api/coach/reports/7/export?format=json')
    expect(row.text()).toContain('#3／v2')
    expect(row.text()).toContain('abc123def4567890')
    expect(w.get('[data-testid="report-8"] [data-testid="sim-tag"]').text()).toBe('模擬')
    expect(w.text()).toContain('完全一致')
  })

  it('一般使用者產生自己的個人報告', async () => {
    const { w, f } = await mountView(CoachReportsView, { 'GET /api/coach/me/reports': { body: { reports: [] } }, 'POST /api/coach/me/reports': { status: 201, body: R({ id: 9 }) } })
    expect(w.get('[data-testid="empty"]').exists()).toBe(true)
    expect(w.find('[data-testid="type"]').exists()).toBe(false)
    await w.get('[data-testid="gen-form"]').trigger('submit')
    await flushPromises()
    expect(f.calls.some((c) => c.method === 'POST' && c.url === '/api/coach/me/reports')).toBe(true)
    expect(w.get('[data-testid="notice"]').text()).toContain('報告 #9')
  })

  it('管理員依類型產生；未選對象時提示', async () => {
    currentUser.value = ADMIN
    const { w, f } = await mountView(CoachReportsView, {
      'GET /api/admin/coach/reports': { body: { reports: [R({ type: 'team', teamId: 1, subjectCode: null })] } },
      'GET /api/admin/users': { body: [fx.adminRow(), fx.adminUser()] },
      'GET /api/admin/coach/teams': { body: [{ id: 1, name: '研發一組', description: '', isActive: true, createdAt: 'x', currentMembers: 4, totalMemberships: 4 }] },
      'POST /api/admin/coach/reports': { status: 201, body: R({ id: 12 }) }
    })
    expect(w.get('[data-testid="report-7"]').text()).toContain('團隊 #1')
    await w.get('[data-testid="gen-form"]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid="load-error"]').text()).toContain('請選擇使用者')
    await w.get('[data-testid="user"]').setValue('2')
    await w.get('[data-testid="gen-form"]').trigger('submit')
    await flushPromises()
    expect(f.calls.find((c) => c.method === 'POST')!.body).toEqual({ type: 'individual', userId: 2 })
    await w.get('[data-testid="type"]').setValue('organization')
    await w.get('[data-testid="gen-form"]').trigger('submit')
    await flushPromises()
    expect(f.calls.filter((c) => c.method === 'POST').at(-1)!.body).toEqual({ type: 'organization' })
  })

  it('載入失敗顯示訊息', async () => {
    const { w } = await mountView(CoachReportsView, { 'GET /api/coach/me/reports': { status: 500, body: { detail: '壞了' } } })
    expect(w.get('[data-testid="load-error"]').text()).toContain('壞了')
  })
})

describe('路由', () => {
  it('登入使用者可進入；未登入導向登入', async () => {
    mockFetch({})
    for (const [path, name] of [['/coach', 'coach-dashboard'], ['/coach/reports', 'coach-reports']] as const) {
      currentUser.value = USER
      const r = makeRouter()
      await r.push(path)
      expect(r.currentRoute.value.name).toBe(name)
      currentUser.value = null
      const r2 = makeRouter()
      await r2.push(path)
      expect(r2.currentRoute.value.name).toBe('login')
    }
  })
})
