import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { setAgentFilter } from '../src/app/agent-filter'
import { adminScope, resetScope } from '../src/app/scope-filter'
import { currentUser, sessionChecked } from '../src/app/session'
import HistoryView from '../src/app/views/HistoryView.vue'
import OutputsView from '../src/app/views/OutputsView.vue'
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
  'GET /api/data/sessions': { body: [fx.session()] },
  'GET /api/data/search': { body: fx.searchResult() }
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

describe('提問歷史', () => {
  it('載入最近訊息、搜尋帶關鍵字與分頁參數、管理者看到電腦帳號', async () => {
    currentUser.value = ADMIN
    const { w, f } = await mountView(HistoryView)
    expect(w.findAll('[data-testid="hit"]')).toHaveLength(1)
    expect(w.get('[data-testid="hit"]').text()).toContain('HOST-A／alice')
    await w.get('[data-testid="search-input"]').setValue('alpha')
    await w.get('[data-testid="search-button"]').trigger('click')
    await w.get('form.searchbar').trigger('submit')
    await flushPromises()
    const search = dataCalls(f).filter((c) => c.url.startsWith('/api/data/search')).map((c) => params(c.url))
    expect(search.at(-1)).toMatchObject({ q: 'alpha', limit: '20', offset: '0', range: 'all' })
  })

  it('一般使用者不顯示電腦帳號；點選命中開啟 session 詳情', async () => {
    currentUser.value = USER
    const { w } = await mountView(HistoryView)
    expect(w.get('[data-testid="hit"]').text()).not.toContain('HOST-A／alice')
    await w.get('[data-testid="hit"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="detail"]').exists()).toBe(true)
    expect(w.findAll('[data-testid="detail-msg"]')).toHaveLength(1)
  })

  it('開啟他人或不存在的 session（404）顯示訊息，不顯示詳情', async () => {
    currentUser.value = USER
    const { w } = await mountView(HistoryView, '/', { 'GET /api/data/sessions/S1': { status: 404, body: { detail: '找不到此 Session' } } })
    await w.get('[data-testid="hit"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="detail-msg"]').exists()).toBe(false)
    expect(w.text()).toContain('找不到此 Session')
  })

  it('沒有結果時提示（不再提到「設定」匯入）', async () => {
    currentUser.value = USER
    const { w } = await mountView(HistoryView, '/', { 'GET /api/data/search': { body: { total: 0, hits: [] } } })
    expect(w.get('[data-testid="empty-hint"]').text()).not.toContain('設定')
  })
})

describe('Session 產出', () => {
  it('列出 session，選取後顯示檔案變更', async () => {
    currentUser.value = USER
    const { w, f, router } = await mountView(OutputsView)
    expect(w.find('[data-testid="session-S1"]').exists()).toBe(true)
    await w.get('[data-testid="session-S1"]').trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(router.currentRoute.value.query.session).toBe('S1'))
    expect(dataCalls(f).some((c) => c.url.startsWith('/api/data/sessions/S1/outputs'))).toBe(true)
    expect(w.get('[data-testid="file-table"]').text()).toContain('a.py')
  })

  it('由網址帶入 session；管理者清單顯示電腦帳號', async () => {
    currentUser.value = ADMIN
    const { w } = await mountView(OutputsView, '/outputs?session=S1')
    expect(w.get('[data-testid="session-S1"]').text()).toContain('HOST-A／alice')
    expect(w.find('[data-testid="file-table"]').exists()).toBe(true)
  })

  it('不屬於自己的 session（404）顯示訊息', async () => {
    currentUser.value = USER
    const { w } = await mountView(OutputsView, '/outputs?session=S1', {
      'GET /api/data/sessions/S1/outputs': { status: 404, body: { detail: '找不到此 Session' } }
    })
    expect(w.text()).toContain('找不到此 Session')
    expect(w.find('[data-testid="file-table"]').exists()).toBe(false)
  })
})
