// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import ProjectsView from '../src/renderer/views/ProjectsView.vue'
import SkillsView from '../src/renderer/views/SkillsView.vue'
import TodayView from '../src/renderer/views/TodayView.vue'
import type { DbState } from '../src/shared/types'

const ok = <T,>(data: T) => ({ ok: true as const, data })
const fail = (code: string, message: string) => ({ ok: false as const, error: { code, message } })

const totals = (over: Record<string, number> = {}) => ({
  input: 1_000_000, output: 200_000, cacheCreation: 0, cacheRead: 0, total: 1_200_000, costUsd: 4.5, unpricedMessages: 0, messages: 4, ...over
})

const overview = (over: Record<string, unknown> = {}) => ({
  generatedAt: '2026-03-02T05:00:00.000Z',
  timezone: 'Asia/Taipei',
  tokens: totals(),
  topProjects: [
    { projectId: 1, folderKey: 'p-a', displayPath: 'C:\\w\\alpha', input: 1_000_000, output: 200_000, cacheCreation: 0, cacheRead: 0, total: 1_200_000, costUsd: 4.5, unpricedMessages: 0, messages: 4, sessions: 1, lastTs: '2026-03-02T04:00:00.000Z' }
  ],
  skills: {
    totalMessages: 4,
    rows: [
      { skill: 'demo', messages: 2, tokens: 900_000, share: 0.5 },
      { skill: null, messages: 2, tokens: 300_000, share: 0.5 }
    ],
    invocations: []
  },
  hourly: [{ hour: '2026-03-02T09:00', messages: 4, prompts: 1, tokens: 1_200_000 }],
  recentSessions: [
    { sessionId: 's1', title: '整理用量', projectId: 1, folderKey: 'p-a', displayPath: 'C:\\w\\alpha', firstTs: '2026-03-02T01:00:00.000Z', lastTs: '2026-03-02T04:00:00.000Z', messages: 5, tokens: 1_200_000, changedFiles: 3 }
  ],
  ...over
})

let api: Record<string, any>
let dbStateCb: ((s: DbState) => void) | undefined

beforeEach(() => {
  dbStateCb = undefined
  api = {
    onDbState: vi.fn((cb) => {
      dbStateCb = cb
      return () => {}
    })
  }
  ;(globalThis as any).window.api = api
})

const mountWithRouter = async (comp: any) => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: comp }, { path: '/outputs', component: { template: '<div/>' } }] })
  router.push('/')
  await router.isReady()
  const w = mount(comp, { global: { plugins: [router] } })
  await flushPromises()
  return w
}

describe('今日總覽', () => {
  it('顯示 token 總量、估算費用、Top 專案、SKILL 占比與最近 session', async () => {
    api.getOverview = vi.fn().mockResolvedValue(ok(overview()))
    const w = await mountWithRouter(TodayView)
    const t = w.text()
    expect(t).toContain('1.2M')
    expect(t).toContain('1,200,000 token')
    expect(t).toContain('$4.50')
    expect(t).toContain('估算值')
    expect(t).toContain('alpha')
    expect(t).toContain('50%')
    expect(t).toContain('（未使用 SKILL）')
    expect(t).toContain('整理用量')
    expect(t).toContain('3 個')
    expect(w.find('[data-testid=empty-hint]').exists()).toBe(false)
    expect(w.find('[data-testid=hourly-chart] svg').exists()).toBe(true)
  })

  it('有未設定單價的模型時顯示警示，費用不含該部分', async () => {
    api.getOverview = vi.fn().mockResolvedValue(ok(overview({ tokens: totals({ unpricedMessages: 2 }) })))
    const w = await mountWithRouter(TodayView)
    expect(w.text()).toContain('2 則回應的模型尚未設定單價')
  })

  it('今日沒有資料時顯示空狀態與匯入提示', async () => {
    api.getOverview = vi.fn().mockResolvedValue(
      ok(overview({ tokens: totals({ input: 0, output: 0, total: 0, costUsd: 0, messages: 0 }), topProjects: [], recentSessions: [], hourly: [], skills: { totalMessages: 0, rows: [], invocations: [] } }))
    )
    const w = await mountWithRouter(TodayView)
    expect(w.get('[data-testid=empty-hint]').text()).toContain('設定')
    expect(w.text()).toContain('$0.00')
    expect(w.text()).toContain('這段期間沒有使用紀錄')
  })

  it('資料庫尚未就緒時顯示提示；就緒後自動重新載入', async () => {
    api.getOverview = vi
      .fn()
      .mockResolvedValueOnce(fail('DB_NOT_READY', '資料庫尚未就緒'))
      .mockResolvedValue(ok(overview()))
    const w = await mountWithRouter(TodayView)
    expect(w.get('[data-testid=load-error]').text()).toContain('資料庫尚未就緒')
    expect(w.text()).not.toContain('1,200,000 token')

    dbStateCb!({ status: 'ready', attempt: 1, maxAttempts: 4 })
    await flushPromises()
    expect(api.getOverview).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid=load-error]').exists()).toBe(false)
    expect(w.text()).toContain('1,200,000 token')
  })
})

describe('專案統計', () => {
  const project = (id: number, key: string, path: string, total: number) => ({
    projectId: id, folderKey: key, displayPath: path, input: total, output: 0, cacheCreation: 0, cacheRead: 0, total,
    costUsd: total / 1e6, unpricedMessages: 0, messages: 2, sessions: 1, lastTs: '2026-03-02T04:00:00.000Z'
  })
  const tokenStats = (total: number, unpriced = 0) => ({
    range: { from: '', to: '' },
    totals: totals({ total, input: total, output: 0, costUsd: total / 1e6, unpricedMessages: unpriced }),
    byModel: [
      { model: 'model-a', input: total, output: 0, cacheCreation: 0, cacheRead: 0, total, costUsd: total / 1e6, unpricedMessages: 0, messages: 2 },
      { model: 'model-b', input: 0, output: 0, cacheCreation: 0, cacheRead: 0, total: 0, costUsd: 0, unpricedMessages: 3, messages: 3 }
    ]
  })

  it('預設顯示最近 7 天，切換期間時以對應的範圍重新查詢', async () => {
    api.getProjectStats = vi.fn().mockResolvedValue(ok([project(1, 'a', 'C:\\w\\alpha', 3_000_000), project(2, 'b', 'C:\\w\\beta', 1_000_000)]))
    api.getTokenStats = vi.fn().mockResolvedValue(ok(tokenStats(4_000_000)))
    const w = await mountWithRouter(ProjectsView)
    expect(api.getProjectStats).toHaveBeenCalledWith('7d')
    expect(w.get('[data-testid=project-table]').text()).toContain('alpha')
    expect(w.text()).toContain('4,000,000')
    expect(w.text()).toContain('75%') // alpha 占 3/4

    await w.get('[data-testid=range-today]').trigger('click')
    await flushPromises()
    expect(api.getProjectStats).toHaveBeenLastCalledWith('today')
    expect(api.getTokenStats).toHaveBeenLastCalledWith('today')
    await w.get('[data-testid=range-all]').trigger('click')
    await flushPromises()
    expect(api.getProjectStats).toHaveBeenLastCalledWith('all')
  })

  it('沒有單價的模型顯示「未設定單價」，並有警示', async () => {
    api.getProjectStats = vi.fn().mockResolvedValue(ok([project(1, 'a', 'C:\\w\\alpha', 1_000_000)]))
    api.getTokenStats = vi.fn().mockResolvedValue(ok(tokenStats(1_000_000, 3)))
    const w = await mountWithRouter(ProjectsView)
    expect(w.get('[data-testid=model-table]').text()).toContain('未設定單價')
    expect(w.get('[data-testid=unpriced-warning]').text()).toContain('3 則')
  })

  it('沒有資料時顯示空狀態', async () => {
    api.getProjectStats = vi.fn().mockResolvedValue(ok([]))
    api.getTokenStats = vi.fn().mockResolvedValue(ok({ range: { from: '', to: '' }, totals: totals({ total: 0, input: 0, output: 0, costUsd: 0, messages: 0 }), byModel: [] }))
    const w = await mountWithRouter(ProjectsView)
    expect(w.find('[data-testid=empty-hint]').exists()).toBe(true)
    expect(w.find('[data-testid=project-table]').exists()).toBe(false)
  })
})

describe('SKILL 與時段', () => {
  const skills = {
    totalMessages: 4,
    rows: [
      { skill: 'demo', messages: 2, tokens: 900_000, share: 0.5 },
      { skill: 'other', messages: 1, tokens: 100_000, share: 0.25 },
      { skill: null, messages: 1, tokens: 50_000, share: 0.25 }
    ],
    invocations: [{ skill: 'demo', slashCommands: 2, toolCalls: 1 }]
  }
  const hourly = {
    timezone: 'Asia/Taipei',
    series: [],
    heatmap: [{ dow: 1, hour: 9, messages: 3, tokens: 500_000 }, { dow: 2, hour: 10, messages: 1, tokens: 100_000 }]
  }

  it('顯示 SKILL 占比、呼叫次數、時段分布與熱度圖', async () => {
    api.getSkillStats = vi.fn().mockResolvedValue(ok(skills))
    api.getHourlyStats = vi.fn().mockResolvedValue(ok(hourly))
    const w = await mountWithRouter(SkillsView)
    const t = w.text()
    expect(t).toContain('demo')
    expect(t).toContain('50%')
    expect(t).toContain('25%')
    expect(t).toContain('（未使用 SKILL）')
    expect(w.get('[data-testid=invocation-table]').text()).toMatch(/demo\s*2\s*1\s*3/)
    expect(w.find('[data-testid=heatmap]').exists()).toBe(true)
    expect(w.find('[data-testid=hourly-chart] svg').exists()).toBe(true)
    expect(t).toContain('Asia/Taipei')
  })

  it('切換期間與熱度指標', async () => {
    api.getSkillStats = vi.fn().mockResolvedValue(ok(skills))
    api.getHourlyStats = vi.fn().mockResolvedValue(ok(hourly))
    const w = await mountWithRouter(SkillsView)
    await w.get('[data-testid=range-30d]').trigger('click')
    await flushPromises()
    expect(api.getSkillStats).toHaveBeenLastCalledWith('30d')
    expect(api.getHourlyStats).toHaveBeenLastCalledWith('30d')
    await w.get('[data-testid=heat-metric]').setValue('tokens')
    expect(w.find('[data-testid=heatmap]').exists()).toBe(true)
  })

  it('沒有資料時顯示空狀態', async () => {
    api.getSkillStats = vi.fn().mockResolvedValue(ok({ totalMessages: 0, rows: [], invocations: [] }))
    api.getHourlyStats = vi.fn().mockResolvedValue(ok({ timezone: 'UTC', series: [], heatmap: [] }))
    const w = await mountWithRouter(SkillsView)
    expect(w.find('[data-testid=empty-hint]').exists()).toBe(true)
    expect(w.find('[data-testid=invocation-table]').exists()).toBe(false)
  })
})
