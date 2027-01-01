import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { setAgentFilter } from '../src/app/agent-filter'
import { adminScope, resetScope } from '../src/app/scope-filter'
import { currentUser, sessionChecked } from '../src/app/session'
import ConversationsView from '../src/app/views/ConversationsView.vue'
import ProjectsView from '../src/app/views/ProjectsView.vue'
import SkillsView from '../src/app/views/SkillsView.vue'
import TodayView from '../src/app/views/TodayView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession } from './helpers'
import * as fx from './fixtures'

// 測試結束要卸載畫面，否則先前測試掛載的畫面仍在監聽全域的篩選狀態，會多送請求
const mounted: VueWrapper[] = []
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount())
})

beforeEach(() => {
  resetSession()
  resetScope()
  setAgentFilter('all')
})

const ROUTES = {
  'GET /api/data/overview': { body: fx.overview() },
  'GET /api/data/stats/tokens': { body: fx.tokenStats() },
  'GET /api/data/stats/projects': { body: [fx.project()] },
  'GET /api/data/stats/skills': { body: fx.skills() },
  'GET /api/data/stats/hourly': { body: fx.hourly() },
  'GET /api/data/sessions/S1/outputs': { body: fx.outputs() },
  'GET /api/data/sessions/S1': { body: fx.detail() },
  'GET /api/data/sessions': { body: [fx.session()] }
}

async function mountView(view: object, path = '/', routes: Record<string, { status?: number; body?: unknown }> = {}) {
  sessionChecked.value = true // 已登入的狀態由測試直接設定，避免守衛再向（模擬的）後端確認而清掉
  const f = mockFetch({ ...ROUTES, ...routes })
  const router = makeRouter()
  router.push(path)
  await router.isReady()
  const w = mount(view, { global: { plugins: [router] } })
  mounted.push(w)
  await flushPromises()
  return { w, f, router }
}

const dataCalls = (f: ReturnType<typeof mockFetch>) => f.calls.filter((c) => c.url.startsWith('/api/data/'))
const params = (url: string) => Object.fromEntries(new URL(url, 'http://x').searchParams)

describe('今日總覽', () => {
  it('一般使用者：顯示統計，請求帶時區、不帶 user／hostname', async () => {
    currentUser.value = USER
    const { w, f } = await mountView(TodayView)
    expect(w.text()).toContain('今日總覽')
    expect(w.text()).toContain('4,500')
    const p = params(dataCalls(f)[0].url)
    expect(dataCalls(f)[0].url.startsWith('/api/data/overview')).toBe(true)
    expect(p.tz).toBeTruthy()
    expect(p.user).toBeUndefined()
    expect(p.hostname).toBeUndefined()
    expect(w.find('[data-testid="recent-sessions"] th').exists()).toBe(true)
    expect(w.text()).not.toContain('電腦／帳號')
  })

  it('一般使用者即使存有管理者篩選，也不會送出 user／hostname', async () => {
    currentUser.value = USER
    adminScope.user = '5'
    adminScope.hostname = 'HOST-B'
    const { f } = await mountView(TodayView)
    const p = params(dataCalls(f)[0].url)
    expect(p.user).toBeUndefined()
    expect(p.hostname).toBeUndefined()
  })

  it('管理者：顯示「電腦／帳號」欄；篩選改變即重新載入並帶參數', async () => {
    currentUser.value = ADMIN
    const { w, f } = await mountView(TodayView)
    expect(w.text()).toContain('電腦／帳號')
    expect(w.text()).toContain('HOST-A／alice')
    expect(params(dataCalls(f)[0].url).user).toBeUndefined()
    const before = dataCalls(f).length
    adminScope.user = '2'
    adminScope.hostname = 'HOST-A'
    await nextTick()
    await flushPromises()
    expect(dataCalls(f).length).toBe(before + 1)
    const last = params(dataCalls(f).at(-1)!.url)
    expect(last.user).toBe('2')
    expect(last.hostname).toBe('HOST-A')
  })

  it('切換 Agent 時重新載入並帶 source；選「全部」不帶', async () => {
    currentUser.value = USER
    const { f } = await mountView(TodayView)
    expect(params(dataCalls(f)[0].url).source).toBeUndefined()
    setAgentFilter('codex')
    await nextTick()
    await flushPromises()
    expect(params(dataCalls(f).at(-1)!.url).source).toBe('codex')
    setAgentFilter('all')
    await nextTick()
    await flushPromises()
    expect(params(dataCalls(f).at(-1)!.url).source).toBeUndefined()
  })

  it('沒有資料時顯示說明（不再提到「設定」匯入）', async () => {
    currentUser.value = USER
    const { w } = await mountView(TodayView, '/', { 'GET /api/data/overview': { body: fx.overview(true) } })
    const hint = w.get('[data-testid="empty-hint"]').text()
    expect(hint).toContain('還沒有使用紀錄')
    expect(hint).not.toContain('設定')
  })

  it('後端錯誤時顯示錯誤訊息', async () => {
    currentUser.value = USER
    const { w } = await mountView(TodayView, '/', { 'GET /api/data/overview': { status: 500, body: { detail: '資料庫暫時無法使用' } } })
    expect(w.get('[data-testid="load-error"]').text()).toBe('資料庫暫時無法使用')
  })
})

describe('專案統計', () => {
  it('依範圍與 Agent 請求專案與 token 統計', async () => {
    currentUser.value = USER
    const { w, f } = await mountView(ProjectsView)
    const urls = dataCalls(f).map((c) => c.url)
    expect(urls.some((u) => u.startsWith('/api/data/stats/projects') && params(u).range === '7d')).toBe(true)
    expect(urls.some((u) => u.startsWith('/api/data/stats/tokens') && params(u).range === '7d')).toBe(true)
    expect(w.find('[data-testid="project-table"]').exists()).toBe(true)
    expect(w.text()).toContain('alice')
  })

  it('切換時間範圍重新載入', async () => {
    currentUser.value = USER
    const { w, f } = await mountView(ProjectsView)
    await w.get('[data-testid="range-30d"]').trigger('click')
    await flushPromises()
    expect(dataCalls(f).some((c) => params(c.url).range === '30d')).toBe(true)
  })

  it('錯誤時顯示訊息', async () => {
    currentUser.value = USER
    const { w } = await mountView(ProjectsView, '/', { 'GET /api/data/stats/projects': { status: 500, body: { detail: '壞了' } } })
    expect(w.get('[data-testid="load-error"]').text()).toBe('壞了')
  })
})

describe('SKILL 與時段', () => {
  it('顯示 SKILL 占比與工具', async () => {
    currentUser.value = USER
    const { w, f } = await mountView(SkillsView)
    expect(w.text()).toContain('brainstorm')
    expect(w.find('[data-testid="invocation-table"]').exists()).toBe(true)
    expect(dataCalls(f).some((c) => c.url.startsWith('/api/data/stats/hourly') && !!params(c.url).tz)).toBe(true)
  })
})

describe('對話紀錄', () => {
  const listCalls = (f: ReturnType<typeof mockFetch>) => dataCalls(f).filter((c) => /^\/api\/data\/sessions\?/.test(c.url)).map((c) => params(c.url))

  it('依專案列出 session；管理者看到電腦帳號；搜尋帶關鍵字並顯示命中片段', async () => {
    currentUser.value = ADMIN
    const { w, f } = await mountView(ConversationsView, '/conversations', {
      'GET /api/data/sessions': { body: [fx.session({ matchCount: 1, snippet: 'alice 想問 alpha 專案的進度' })] }
    })
    expect(w.get('[data-testid="project-group"] h3').text()).toContain('alice')
    expect(w.get('[data-testid="session-S1"]').text()).toContain('HOST-A／alice')
    expect(w.find('[data-testid="match"]').exists()).toBe(false)
    expect(listCalls(f).at(-1)).toMatchObject({ range: 'all', limit: '100', offset: '0' })
    expect(listCalls(f).at(-1)!.q).toBeUndefined()
    await w.get('[data-testid="search-input"]').setValue('alpha')
    await w.get('form.filters').trigger('submit')
    await flushPromises()
    expect(listCalls(f).at(-1)).toMatchObject({ q: 'alpha' })
    expect(w.get('[data-testid="match"]').text()).toContain('符合 1 則')
    expect(w.get('[data-testid="match"] mark').text()).toBe('alpha')
  })

  it('選取後依時間順序顯示回合、工具呼叫與檔案變更；一般使用者不顯示電腦帳號', async () => {
    currentUser.value = USER
    const at = (min: number) => `2026-10-21T04:0${min}:00Z`
    const msg = (messageId: number, role: 'user' | 'assistant', text: string, toolCalls: object[] = []) =>
      ({ messageId, role, ts: at(messageId), model: null, skill: null, command: null, sidechain: false, text, toolCalls })
    const edit = { name: 'Edit', filePath: '/work/alice/a.py', skillName: null, actionKind: null, input: null }
    const { w, f, router } = await mountView(ConversationsView, '/conversations', {
      'GET /api/data/sessions/S1': { body: { session: fx.session(), messages: [msg(1, 'assistant', '接續上次'), msg(2, 'user', '改 a.py'), msg(3, 'assistant', '好', [edit]), msg(4, 'user', '謝謝')] } }
    })
    expect(w.get('[data-testid="session-S1"]').text()).not.toContain('HOST-A／alice')
    await w.get('[data-testid="session-S1"]').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.query.session).toBe('S1'))
    await flushPromises()
    expect(dataCalls(f).some((c) => c.url.startsWith('/api/data/sessions/S1/outputs'))).toBe(true)
    expect(w.findAll('[data-testid="turn"]').map((t) => t.findAll('[data-testid="detail-msg"]').length)).toEqual([1, 2, 1])
    expect(w.findAll('[data-testid="turn-files"]').map((t) => t.text())).toEqual(['本回合變更：a.py'])
    expect(w.get('[data-testid="file-table"]').text()).toContain('a.py')
    expect(w.find('[data-testid="tool-input"]').exists()).toBe(false) // 預設收合
    await w.get('[data-testid="toggle-all"]').trigger('click')
    expect(w.get('[data-testid="tool-input"]').text()).toBe('—')
  })

  it('搜尋後開啟 session：標示命中訊息並可跳下一筆', async () => {
    currentUser.value = USER
    const msg = (messageId: number, text: string) => ({ messageId, role: 'user', ts: '2026-10-21T04:00:00Z', model: null, skill: null, command: null, sidechain: false, text })
    const { w } = await mountView(ConversationsView, '/conversations?session=S1', {
      'GET /api/data/sessions/S1': { body: { session: fx.session(), messages: [msg(1, '無關'), msg(2, 'Alpha 一'), msg(3, 'alpha 二')] } }
    })
    await w.get('[data-testid="search-input"]').setValue('alpha')
    await w.get('form.filters').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid="match-nav"]').text()).toContain('1 / 2')
    expect(w.get('[data-message="2"]').classes()).toContain('focus')
    await w.get('[data-testid="match-next"]').trigger('click')
    expect(w.get('[data-message="3"]').classes()).toContain('focus')
  })

  it('由舊網址帶入 session 會導到對話紀錄', async () => {
    currentUser.value = USER
    for (const old of ['/history?session=S1', '/outputs?session=S1']) {
      const { w, router } = await mountView(ConversationsView, old)
      expect(router.currentRoute.value.fullPath).toBe('/conversations?session=S1')
      expect(w.find('[data-testid="file-table"]').exists()).toBe(true)
    }
  })

  it('開啟他人或不存在的 session（404）顯示訊息，不顯示內容', async () => {
    currentUser.value = USER
    const notFound = { status: 404, body: { detail: '找不到此 Session' } }
    const { w } = await mountView(ConversationsView, '/conversations?session=S1', {
      'GET /api/data/sessions/S1': notFound,
      'GET /api/data/sessions/S1/outputs': notFound
    })
    expect(w.text()).toContain('找不到此 Session')
    expect(w.find('[data-testid="detail-msg"]').exists()).toBe(false)
    expect(w.find('[data-testid="file-table"]').exists()).toBe(false)
  })

  it('沒有資料時提示（不提到「設定」匯入）', async () => {
    currentUser.value = USER
    const { w } = await mountView(ConversationsView, '/conversations', { 'GET /api/data/sessions': { body: [] } })
    expect(w.get('[data-testid="empty-hint"]').text()).not.toContain('設定')
  })
})
