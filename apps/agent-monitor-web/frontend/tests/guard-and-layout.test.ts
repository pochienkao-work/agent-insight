import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import App from '../src/app/App.vue'
import { safeRedirect } from '../src/app/router'
import { currentUser } from '../src/app/session'
import { ADMIN, USER, makeRouter, mockFetch, resetSession } from './helpers'

beforeEach(() => resetSession())

async function boot(path: string, me: { status: number; body?: unknown }, extra: Record<string, never | object> = {}) {
  const f = mockFetch({
    'GET /api/auth/me': me,
    'POST /api/auth/logout': { body: { ok: true } },
    ...(extra as Record<string, { body?: unknown; status?: number }>)
  })
  const router = makeRouter()
  router.push(path)
  await router.isReady()
  const w = mount(App, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router, f }
}

describe('路由守衛', () => {
  it('未登入造訪任何頁面都導向登入頁，並記住原頁面', async () => {
    const { router } = await boot('/conversations', { status: 401, body: { detail: '請先登入' } })
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/conversations')
  })

  it('未登入造訪預設首頁不帶 redirect', async () => {
    const { router } = await boot('/today', { status: 401 })
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBeUndefined()
  })

  it('已登入的一般使用者可進入查詢頁，已登入造訪登入頁會被導回首頁', async () => {
    const { router } = await boot('/projects', { status: 200, body: USER })
    expect(router.currentRoute.value.name).toBe('projects')
    await router.push('/login')
    expect(router.currentRoute.value.name).toBe('today')
  })

  it('一般使用者不得進入任何管理畫面', async () => {
    const { router } = await boot('/today', { status: 200, body: USER })
    for (const p of ['/admin/users', '/admin/machines', '/admin/stats']) {
      await router.push(p)
      expect(router.currentRoute.value.name, p).toBe('today')
    }
  })

  it('管理者可進入管理畫面', async () => {
    const { router } = await boot('/admin/users', { status: 200, body: ADMIN })
    expect(router.currentRoute.value.name).toBe('admin-users')
    await router.push('/admin/stats')
    expect(router.currentRoute.value.name).toBe('admin-stats')
  })

  it('後端無法連線時視為未登入', async () => {
    const { router } = await boot('/today', { status: 500 })
    expect(router.currentRoute.value.name).toBe('login')
  })

  it('未知路徑導向首頁（再依登入狀態處理）', async () => {
    const { router } = await boot('/nope/nothing', { status: 200, body: USER })
    expect(router.currentRoute.value.name).toBe('today')
  })
})

describe('safeRedirect', () => {
  it('只接受站內路徑', () => {
    expect(safeRedirect('/conversations')).toBe('/conversations')
    expect(safeRedirect('/admin/users?x=1')).toBe('/admin/users?x=1')
    for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', '', undefined, null, 42, ['/a']]) {
      expect(safeRedirect(bad), String(bad)).toBe('/today')
    }
  })
})

describe('版面與導覽', () => {
  it('一般使用者：看到查詢與帳號選單，沒有系統管理', async () => {
    const { w } = await boot('/today', { status: 200, body: USER })
    expect(w.find('[data-testid="nav-today"]').exists()).toBe(true)
    expect(w.find('[data-testid="nav-my-computer"]').exists()).toBe(false)
    expect(w.find('[data-testid="nav-password"]').exists()).toBe(false)
    expect(w.find('[data-testid="nav-section-account"]').exists()).toBe(false)
    expect(w.find('[data-testid="nav-section-admin"]').exists()).toBe(false)
    for (const n of ['admin-users', 'admin-machines', 'admin-stats']) expect(w.find(`[data-testid="nav-${n}"]`).exists(), n).toBe(false)
    expect(w.get('[data-testid="user-name"]').text()).toBe('Alice')
    expect(w.get('[data-testid="user-role"]').text()).toBe('一般使用者')
  })

  it('管理者：多出全體統計、使用者管理、電腦與帳號對應', async () => {
    const { w } = await boot('/today', { status: 200, body: ADMIN })
    expect(w.find('[data-testid="nav-section-admin"]').exists()).toBe(true)
    for (const n of ['admin-users', 'admin-machines', 'admin-stats']) expect(w.find(`[data-testid="nav-${n}"]`).exists(), n).toBe(true)
    expect(w.get('[data-testid="user-role"]').text()).toBe('系統管理者')
  })

  it('選單依群組分類，點群組標題可收合／展開（含目前頁面所在群組）；狀態會記住', async () => {
    localStorage.removeItem('amw:nav-groups-closed')
    const { w } = await boot('/today', { status: 200, body: ADMIN })
    const visible = (n: string) => (w.get(`[data-testid="nav-${n}"]`).element as HTMLElement).style.display !== 'none'
    for (const s of ['data', 'coach', 'admin', 'admin_coach']) expect(w.find(`[data-testid="nav-section-${s}"]`).exists(), s).toBe(true)
    expect(visible('coach-dashboard')).toBe(true)
    await w.get('[data-testid="nav-section-coach"]').trigger('click')
    expect(visible('coach-dashboard')).toBe(false)
    expect(w.get('[data-testid="nav-section-coach"]').attributes('aria-expanded')).toBe('false')
    expect(JSON.parse(localStorage.getItem('amw:nav-groups-closed') ?? '[]')).toContain('coach')
    await w.get('[data-testid="nav-section-coach"]').trigger('click')
    expect(visible('coach-dashboard')).toBe(true)
    // 目前頁面所在的群組也可以收合
    await w.get('[data-testid="nav-section-data"]').trigger('click')
    expect(visible('today')).toBe(false)
    localStorage.removeItem('amw:nav-groups-closed')
  })

  it('查詢頁顯示 Agent 切換器，帳號頁不顯示', async () => {
    const { w, router } = await boot('/today', { status: 200, body: USER })
    expect(w.find('[data-testid="agent-switcher"]').exists()).toBe(true)
    await router.push('/password')
    await flushPromises()
    expect(w.find('[data-testid="agent-switcher"]').exists()).toBe(false)
  })

  it('預設密碼時顯示提示橫幅，否則不顯示', async () => {
    const a = await boot('/today', { status: 200, body: { ...ADMIN, defaultPassword: true } })
    expect(a.w.find('[data-testid="default-password-banner"]').exists()).toBe(true)
    a.w.unmount()
    resetSession()
    const b = await boot('/today', { status: 200, body: ADMIN })
    expect(b.w.find('[data-testid="default-password-banner"]').exists()).toBe(false)
  })

  it('登出：清除狀態並回到登入頁', async () => {
    const { w, router, f } = await boot('/today', { status: 200, body: USER })
    await w.get('[data-testid="user-button"]').trigger('click')
    await w.get('[data-testid="user-logout"]').trigger('click')
    await flushPromises()
    expect(f.calls.some((c) => c.method === 'POST' && c.url === '/api/auth/logout')).toBe(true)
    expect(currentUser.value).toBeNull()
    expect(router.currentRoute.value.name).toBe('login')
    expect(w.find('[data-testid="sidebar"]').exists()).toBe(false)
  })

  it('登入頁不顯示側欄', async () => {
    const { w } = await boot('/login', { status: 401 })
    expect(w.find('[data-testid="login-form"]').exists()).toBe(true)
    expect(w.find('[data-testid="sidebar"]').exists()).toBe(false)
  })
})
