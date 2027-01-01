// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import App from '../src/renderer/App.vue'
import { agentArgs, agentFilter, agentParam, setAgentFilter } from '../src/renderer/agent-filter'
import AgentSwitcher from '../src/renderer/components/AgentSwitcher.vue'
import HistoryView from '../src/renderer/views/HistoryView.vue'
import ProjectsView from '../src/renderer/views/ProjectsView.vue'
import SkillsView from '../src/renderer/views/SkillsView.vue'
import TodayView from '../src/renderer/views/TodayView.vue'
import { fmtCost } from '../src/renderer/format'

// 多 Agent 畫面（FR-04、05、06、07、09）。全為自製假資料。
const ok = <T,>(data: T) => ({ ok: true as const, data })
const KEY = 'agent-monitor:agent-filter'

const counts = (total: number) => ({ input: total, output: 0, cacheCreation: 0, cacheRead: 0, total })
const cost = (usd: number, over: Record<string, unknown> = {}) => ({ costUsd: usd, unpricedMessages: 0, costAvailable: usd > 0, costIncomplete: false, ...over })

const claudeStat = { source: 'claude-code', messages: 10, prompts: 3, sessions: 2, hasTokens: true, ...counts(2_000_000), ...cost(6) }
const codexStat = { source: 'codex', messages: 6, prompts: 2, sessions: 1, hasTokens: true, ...counts(1_000_000), ...cost(3) }
const geminiStat = { source: 'gemini', messages: 0, prompts: 5, sessions: 2, hasTokens: false, ...counts(0), ...cost(0) }

const overview = (over: Record<string, unknown> = {}) => ({
  generatedAt: '2026-03-02T05:00:00.000Z',
  timezone: 'Asia/Taipei',
  tokens: { ...counts(3_000_000), ...cost(9, { costIncomplete: true }), messages: 16 },
  bySource: [claudeStat, codexStat, geminiStat],
  noTokenSources: ['gemini'],
  topProjects: [
    { projectId: 1, source: 'claude-code', folderKey: 'p-a', displayPath: 'C:\\w\\alpha', ...counts(2_000_000), ...cost(6), messages: 10, sessions: 2, lastTs: '2026-03-02T04:00:00.000Z' },
    { projectId: 2, source: 'gemini', folderKey: 'gp', displayPath: 'C:\\w\\gem', ...counts(0), ...cost(0), messages: 0, sessions: 2, lastTs: '2026-03-02T04:30:00.000Z' }
  ],
  skills: { totalMessages: 10, rows: [{ skill: 'demo', messages: 10, tokens: 2_000_000, share: 1 }], invocations: [], concept: 'skill', tools: [{ source: 'codex', name: 'shell_command', calls: 7, messages: 4 }] },
  hourly: [{ hour: '2026-03-02T09:00', messages: 16, prompts: 10, tokens: 3_000_000 }],
  recentSessions: [
    { sessionId: 's1', source: 'claude-code', hasTokens: true, title: '整理用量', projectId: 1, folderKey: 'p-a', displayPath: 'C:\\w\\alpha', firstTs: '', lastTs: '2026-03-02T04:00:00.000Z', messages: 5, tokens: 2_000_000, changedFiles: 3 },
    { sessionId: 'g1', source: 'gemini', hasTokens: false, title: 'Gemini 對話', projectId: 2, folderKey: 'gp', displayPath: 'C:\\w\\gem', firstTs: '', lastTs: '2026-03-02T04:30:00.000Z', messages: 2, tokens: 0, changedFiles: 0 }
  ],
  ...over
})

let api: Record<string, any>
beforeEach(() => {
  localStorage.clear()
  setAgentFilter('all')
  api = { onDbState: vi.fn(() => () => {}) }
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

describe('Agent 切換器（FR-04）', () => {
  it('顯示 全部／Claude／Codex／Gemini／Antigravity／Copilot，預設為全部', () => {
    const w = mount(AgentSwitcher)
    const labels = w.findAll('[role=tab]').map((t) => t.text())
    expect(labels).toEqual(['全部', 'Claude', 'Codex', 'Gemini', 'Antigravity', 'Copilot'])
    expect(w.get('[data-testid=agent-all]').attributes('aria-selected')).toBe('true')
  })

  it('點選後切換並記住：重新載入後仍維持上次的選擇', async () => {
    const w = mount(AgentSwitcher)
    await w.get('[data-testid=agent-codex]').trigger('click')
    expect(agentFilter.value).toBe('codex')
    expect(w.get('[data-testid=agent-codex]').attributes('aria-selected')).toBe('true')
    expect(localStorage.getItem(KEY)).toBe('codex')
    vi.resetModules()
    const fresh = await import('../src/renderer/agent-filter')
    expect(fresh.agentFilter.value).toBe('codex')
  })

  it('儲存的值不合法或無法讀取 localStorage 時，預設為全部', async () => {
    localStorage.setItem(KEY, 'unknown-agent')
    vi.resetModules()
    expect((await import('../src/renderer/agent-filter')).agentFilter.value).toBe('all')
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.resetModules()
    expect((await import('../src/renderer/agent-filter')).agentFilter.value).toBe('all')
    spy.mockRestore()
  })

  it('選「全部」時 API 不帶來源參數，選單一 Agent 時才帶', () => {
    expect(agentArgs()).toEqual([])
    expect(agentParam()).toEqual({})
    setAgentFilter('gemini')
    expect(agentArgs()).toEqual(['gemini'])
    expect(agentParam()).toEqual({ source: 'gemini' })
  })
})

describe('費用顯示（FR-06）', () => {
  it('完全無法計價顯示「—」；部分缺資料註明不完整；舊資料沒有旗標時照常顯示', () => {
    expect(fmtCost({ costUsd: 0, costAvailable: false })).toBe('—')
    expect(fmtCost({ costUsd: 4.5, costAvailable: true, costIncomplete: true })).toBe('$4.50（不完整）')
    expect(fmtCost({ costUsd: 4.5, costAvailable: true, costIncomplete: false })).toBe('$4.50')
    expect(fmtCost({ costUsd: 4.5 })).toBe('$4.50')
  })
})

describe('今日總覽：合併與依 Agent 拆分（FR-05）', () => {
  it('「全部」：合併總計、依 Agent 拆分表；缺 token 的 Agent 顯示「—」並註明；合併費用標示不完整', async () => {
    api.getOverview = vi.fn().mockResolvedValue(ok(overview()))
    const w = await mountWithRouter(TodayView)
    expect(api.getOverview).toHaveBeenCalledWith() // 全部：不帶來源參數
    const split = w.get('[data-testid=source-split-table]')
    expect(split.get('[data-testid=split-claude-code]').text()).toContain('Claude')
    expect(split.get('[data-testid=split-claude-code]').text()).toContain('2M')
    expect(split.get('[data-testid=split-codex]').text()).toContain('Codex')
    const g = split.get('[data-testid=split-gemini]').text()
    expect(g).toContain('Gemini')
    expect(g).toContain('—')
    expect(g).toContain('無 token 資料')
    expect(g).toContain('5') // 提問次數仍顯示
    expect(w.text()).toContain('$9.00')
    expect(w.text()).toContain('估算值（不完整）')
    expect(w.text()).toContain('Gemini 沒有 token 資料，費用不含此部分')
    // 專案與最近 session 標示來源
    expect(w.text()).toContain('Gemini・gem')
    expect(w.findAll('[data-testid=source-tag]').length).toBeGreaterThan(2)
  })

  it('切換到 Codex：以來源參數重新查詢，SKILL 卡改為工具呼叫，不顯示拆分表', async () => {
    api.getOverview = vi.fn().mockResolvedValue(ok(overview()))
    const w = await mountWithRouter(TodayView)
    api.getOverview.mockResolvedValue(ok(overview({
      bySource: [codexStat], noTokenSources: [], tokens: { ...counts(1_000_000), ...cost(3), messages: 6 },
      skills: { totalMessages: 0, rows: [], invocations: [], concept: 'tool', tools: [{ source: 'codex', name: 'shell_command', calls: 7, messages: 4 }] }
    })))
    setAgentFilter('codex')
    await flushPromises()
    expect(api.getOverview).toHaveBeenLastCalledWith('codex')
    expect(w.find('[data-testid=split-card]').exists()).toBe(false)
    expect(w.find('[data-testid=skill-card]').exists()).toBe(false)
    expect(w.get('[data-testid=tool-card]').text()).toContain('shell_command')
    expect(w.get('[data-testid=tool-card]').text()).toContain('7 次')
  })

  it('切換到 Gemini（沒有 token）：token 與費用顯示「—」，說明只有次數與時間，時段圖改以次數呈現', async () => {
    api.getOverview = vi.fn().mockResolvedValue(ok(overview({
      bySource: [geminiStat], noTokenSources: ['gemini'], tokens: { ...counts(0), ...cost(0), messages: 0 },
      topProjects: [], skills: { totalMessages: 0, rows: [], invocations: [], concept: 'activity', tools: [] },
      hourly: [{ hour: '2026-03-02T09:00', messages: 0, prompts: 5, tokens: 0 }]
    })))
    setAgentFilter('gemini')
    const w = await mountWithRouter(TodayView)
    expect(api.getOverview).toHaveBeenCalledWith('gemini')
    const t = w.text()
    expect(t).toContain('這個 Agent 沒有 token 資料，只統計次數與時間')
    expect(w.findAll('.stat .value').slice(0, 2).map((v) => v.text())).toEqual(['—', '—'])
    expect(w.find('[data-testid=activity-card]').exists()).toBe(true)
    expect(t).toContain('5 則提問')
    expect(t).toContain('每小時使用狀況（本機時間，次數）')
  })
})

describe('專案統計', () => {
  it('帶來源參數查詢；無 token 的專案顯示「—」；提示合併費用不完整', async () => {
    const tokenStats = {
      range: { from: '', to: '' }, totals: { ...counts(3_000_000), ...cost(9, { costIncomplete: true }), messages: 16 },
      byModel: [], bySource: [claudeStat, geminiStat], noTokenSources: ['gemini']
    }
    api.getTokenStats = vi.fn().mockResolvedValue(ok(tokenStats))
    api.getProjectStats = vi.fn().mockResolvedValue(ok(overview().topProjects))
    const w = await mountWithRouter(ProjectsView)
    expect(w.get('[data-testid=no-token-note]').text()).toContain('Gemini 沒有 token 資料')
    expect(w.get('[data-testid=total-cost]').text()).toBe('$9.00（不完整）')
    expect(w.find('[data-testid=split-card]').exists()).toBe(true)
    const rows = w.get('[data-testid=project-table]').findAll('tbody tr')
    expect(rows[1].text()).toContain('Gemini')
    expect(rows[1].text()).toContain('—')

    setAgentFilter('claude-code')
    await flushPromises()
    expect(api.getProjectStats).toHaveBeenLastCalledWith('7d', 'claude-code')
    expect(api.getTokenStats).toHaveBeenLastCalledWith('7d', 'claude-code')
    expect(w.find('[data-testid=split-card]').exists()).toBe(false)
  })
})

describe('SKILL 與時段：依 Agent 顯示對應概念（FR-07）', () => {
  const skills = (concept: string, over: Record<string, unknown> = {}) => ({
    totalMessages: 4, rows: [{ skill: 'demo', messages: 4, tokens: 1, share: 1 }], invocations: [], concept,
    tools: [{ source: 'codex', name: 'apply_patch', calls: 3, messages: 2 }], ...over
  })
  const hourly = { timezone: 'Asia/Taipei', series: [{ hour: '2026-03-02T09:00', messages: 2, prompts: 3, tokens: 0 }], heatmap: [{ dow: 1, hour: 9, messages: 2, tokens: 0 }] }

  it('Claude／全部：SKILL；Codex：工具呼叫；Gemini／Copilot：只有次數與時段', async () => {
    api.getSkillStats = vi.fn().mockResolvedValue(ok(skills('skill')))
    api.getHourlyStats = vi.fn().mockResolvedValue(ok(hourly))
    const w = await mountWithRouter(SkillsView)
    expect(w.get('[data-testid=page-title]').text()).toBe('SKILL 與時段')
    expect(w.text()).toContain('SKILL 使用比重')

    api.getSkillStats.mockResolvedValue(ok(skills('tool', { rows: [], totalMessages: 0 })))
    setAgentFilter('codex')
    await flushPromises()
    expect(api.getSkillStats).toHaveBeenLastCalledWith('7d', 'codex')
    expect(w.get('[data-testid=page-title]').text()).toBe('工具與時段')
    expect(w.get('[data-testid=tool-table]').text()).toContain('apply_patch')
    expect(w.text()).not.toContain('SKILL 使用比重')

    api.getSkillStats.mockResolvedValue(ok(skills('activity', { rows: [], tools: [], totalMessages: 0 })))
    setAgentFilter('gemini')
    await flushPromises()
    expect(w.get('[data-testid=page-title]').text()).toBe('提問與時段')
    expect(w.get('[data-testid=activity-note]').text()).toContain('只有提問次數與時間')
    expect(w.text()).toContain('時段分布（本機時間，次數）')
  })

  it('Codex／Gemini 有 SKILL 紀錄：顯示 SKILL 名稱與讀取次數（無 token），並說明是推估', async () => {
    api.getSkillStats = vi.fn().mockResolvedValue(ok(skills('skill', {
      basis: 'reads', totalMessages: 3,
      rows: [{ skill: 'plan-pilot', messages: 2, tokens: 0, share: 2 / 3 }, { skill: 'debugger', messages: 1, tokens: 0, share: 1 / 3 }],
      invocations: [{ skill: 'plan-pilot', slashCommands: 0, toolCalls: 2 }]
    })))
    api.getHourlyStats = vi.fn().mockResolvedValue(ok(hourly))
    setAgentFilter('codex')
    const w = await mountWithRouter(SkillsView)
    expect(w.get('[data-testid=page-title]').text()).toBe('SKILL 與時段')
    expect(w.text()).toContain('plan-pilot')
    expect(w.text()).toContain('2 次')
    expect(w.text()).not.toContain('token　')
    expect(w.get('[data-testid=reads-note]').text()).toContain('讀取 SKILL.md')
  })
})

describe('提問歷史', () => {
  it('依 Agent 篩選搜尋並標示來源', async () => {
    api.searchMessages = vi.fn().mockResolvedValue(ok({ total: 1, hits: [
      { messageId: 1, source: 'codex', role: 'user', ts: '2026-03-02T04:00:00.000Z', sessionId: 's1', sessionTitle: '整理用量', projectId: 1, folderKey: 'p', displayPath: 'C:\\w\\alpha', snippet: '請統計' }
    ] }))
    setAgentFilter('codex')
    const w = await mountWithRouter(HistoryView)
    expect(api.searchMessages).toHaveBeenCalledWith({ q: '', limit: 20, offset: 0, range: 'all', source: 'codex' })
    expect(w.get('[data-testid=hit]').text()).toContain('Codex')
  })
})

describe('使用者選單與基本資料（FR-09）', () => {
  const stub = { template: '<div />' }
  async function mountApp() {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/today', component: stub, meta: { label: '今日總覽' }, name: 'today' },
        { path: '/settings', component: stub, name: 'settings' },
        // 側邊欄會連到這些路徑，補上以免 Vue Router 警告找不到路由
        { path: '/projects', component: stub },
        { path: '/skills', component: stub },
        { path: '/history', component: stub },
        { path: '/outputs', component: stub }
      ]
    })
    await router.push('/today')
    const w = mount(App, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()
    return { w, router }
  }

  beforeEach(() => {
    Object.assign(api, {
      getStatus: vi.fn().mockResolvedValue({ version: '0.2.0', warnings: [] }),
      getDbState: vi.fn().mockResolvedValue({ status: 'ready', attempt: 0, maxAttempts: 0, shared: true }),
      retryDatabase: vi.fn(),
      getUserInfo: vi.fn().mockResolvedValue(ok({ hostname: 'PC-A', osUser: 'alice', version: '0.2.0' }))
    })
  })

  it('左下角有「使用者」，開啟選單後點「基本資料」顯示電腦名稱、帳號、版本', async () => {
    const { w } = await mountApp()
    expect(w.find('[data-testid=user-menu]').exists()).toBe(false)
    await w.get('[data-testid=user-button]').trigger('click')
    expect(w.get('[data-testid=user-menu]').text()).toContain('基本資料')
    await w.get('[data-testid=user-profile]').trigger('click')
    await flushPromises()
    expect(api.getUserInfo).toHaveBeenCalledTimes(1)
    expect(w.get('[data-testid=profile-hostname]').text()).toBe('PC-A')
    expect(w.get('[data-testid=profile-user]').text()).toBe('alice')
    expect(w.get('[data-testid=profile-version]').text()).toBe('v0.2.0')
    expect(w.get('[data-testid=profile-info]').text()).toContain('共用資料庫')
    w.unmount()
  })

  it('可用關閉鈕、點背景或 Esc 關閉', async () => {
    const { w } = await mountApp()
    const open = async () => {
      await w.get('[data-testid=user-button]').trigger('click')
      await w.get('[data-testid=user-profile]').trigger('click')
      await flushPromises()
    }
    await open()
    await w.get('[data-testid=profile-close]').trigger('click')
    expect(w.find('[data-testid=profile-dialog]').exists()).toBe(false)
    await open()
    await w.get('[data-testid=profile-backdrop]').trigger('click')
    expect(w.find('[data-testid=profile-dialog]').exists()).toBe(false)
    await open()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(w.find('[data-testid=profile-dialog]').exists()).toBe(false)
    w.unmount()
  })

  it('Agent 切換器顯示在統計畫面，設定頁不顯示', async () => {
    const { w, router } = await mountApp()
    expect(w.find('[data-testid=agent-switcher]').exists()).toBe(true)
    await router.push('/settings')
    await flushPromises()
    expect(w.find('[data-testid=agent-switcher]').exists()).toBe(false)
    w.unmount()
  })

  it('資料庫版本較舊／唯讀／共用庫連不上時顯示對應提示', async () => {
    api.getDbState.mockResolvedValue({ status: 'unavailable', attempt: 1, maxAttempts: 1, schema: 'older', shared: true, message: '資料庫版本較舊，請由管理者升級資料庫後再連線。' })
    const { w } = await mountApp()
    expect(w.get('[data-testid=db-banner]').text()).toContain('管理者升級')
    expect(w.find('[data-testid=db-banner] button').exists()).toBe(false) // 重試沒用，不顯示重新連線
    w.unmount()

    api.getDbState.mockResolvedValue({ status: 'unavailable', attempt: 4, maxAttempts: 4, shared: true, message: 'ECONNREFUSED' })
    const m2 = await mountApp()
    expect(m2.w.get('[data-testid=db-banner]').text()).toContain('補收')
    m2.w.unmount()

    api.getDbState.mockResolvedValue({ status: 'ready', attempt: 0, maxAttempts: 0, readOnly: true, schema: 'newer', message: '資料庫版本比本程式新，目前只能讀取。' })
    const m3 = await mountApp()
    expect(m3.w.get('[data-testid=db-banner]').text()).toContain('只能讀取')
    m3.w.unmount()
  })
})

describe('SourceSplit：沒有 token 的來源顯示獨立的「估算」', () => {
  const base = { messages: 0, prompts: 2, sessions: 1, input: 0, output: 0, cacheCreation: 0, cacheRead: 0, total: 0, costUsd: 0, unpricedMessages: 0, costAvailable: false, costIncomplete: false }
  it('估算以標籤呈現，實測欄位仍是「—」、不併入占比與費用', async () => {
    const { mount } = await import('@vue/test-utils')
    const SourceSplit = (await import('../src/renderer/components/SourceSplit.vue')).default
    const w = mount(SourceSplit, {
      props: {
        items: [
          { ...base, source: 'claude-code', hasTokens: true, total: 1500, input: 1000, output: 500, messages: 1 },
          { ...base, source: 'gemini', hasTokens: false, estimate: { method: 'chars_v1', inputTokens: 1200, outputTokens: 800, total: 2000, messages: 3 } }
        ]
      }
    })
    const g = w.get('[data-testid="split-gemini"]').text()
    expect(w.get('[data-testid="split-gemini-estimate"]').text()).toContain('估算')
    expect(w.get('[data-testid="split-gemini-estimate"]').attributes('title')).toContain('不併入')
    expect(g).toContain('—') // 實測 token／占比／費用仍是「—」
    expect(w.get('[data-testid="split-claude-code"]').find('[data-testid="split-claude-code-estimate"]').exists()).toBe(false)
    // 占比以實測合計為分母，不含 Gemini 的估算：Claude 為 100%
    expect(w.get('[data-testid="split-claude-code"]').text()).toContain('100')
  })
})
