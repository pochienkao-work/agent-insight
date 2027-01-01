import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setAgentFilter } from '../src/app/agent-filter'
import { adminScope, resetScope } from '../src/app/scope-filter'
import { currentUser, sessionChecked } from '../src/app/session'
import AdminMachinesView from '../src/app/views/AdminMachinesView.vue'
import AdminStatsView from '../src/app/views/AdminStatsView.vue'
import AdminUsersView from '../src/app/views/AdminUsersView.vue'
import { ADMIN, makeRouter, mockFetch, resetSession, type Handler } from './helpers'
import * as fx from './fixtures-admin'

const mounted: VueWrapper[] = []
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()))
beforeEach(() => {
  resetSession()
  resetScope()
  setAgentFilter('all')
  currentUser.value = ADMIN
  sessionChecked.value = true
})

async function mountView(view: object, routes: Record<string, Handler>, path = '/') {
  const f = mockFetch(routes)
  const router = makeRouter()
  router.push(path)
  await router.isReady()
  const w = mount(view, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return { w, f, router }
}
const calls = (f: ReturnType<typeof mockFetch>, method: string, prefix: string) =>
  f.calls.filter((c) => c.method === method && c.url.startsWith(prefix))
const params = (url: string) => Object.fromEntries(new URL(url, 'http://x').searchParams)

// ---------------- 使用者管理 ----------------

const USERS_OK = (): Record<string, Handler> => ({
  'GET /api/admin/users': {
    body: [fx.adminRow(), fx.adminUser(), fx.adminUser({ id: 3, account: 'bob', displayName: '', machines: [] })]
  }
})

describe('使用者管理', () => {
  it('列出使用者；內建 admin 沒有刪除與停用按鈕，一般使用者有', async () => {
    const { w } = await mountView(AdminUsersView, USERS_OK())
    expect(w.findAll('[data-testid="user-table"] tbody tr')).toHaveLength(3)
    const admin = w.get('[data-testid="user-row-admin"]')
    expect(admin.text()).toContain('內建')
    expect(admin.find('[data-testid="user-delete"]').exists()).toBe(false)
    expect(admin.find('[data-testid="user-toggle"]').exists()).toBe(false)
    expect(admin.find('[data-testid="user-edit"]').exists()).toBe(true)
    expect(admin.find('[data-testid="user-reset"]').exists()).toBe(true)
    const alice = w.get('[data-testid="user-row-alice"]')
    expect(alice.find('[data-testid="user-delete"]').exists()).toBe(true)
    expect(alice.text()).toContain('HOST-A／alice')
    expect(w.get('[data-testid="user-row-bob"]').text()).toContain('尚未對應')
  })

  it('載入失敗顯示訊息', async () => {
    const { w } = await mountView(AdminUsersView, { 'GET /api/admin/users': { status: 500, body: { detail: '壞了' } } })
    expect(w.get('[data-testid="load-error"]').text()).toBe('壞了')
  })

  it('新增：前端驗證不送出；成功送出內容並重新載入與提示', async () => {
    const { w, f } = await mountView(AdminUsersView, {
      ...USERS_OK(),
      'POST /api/admin/users': { status: 201, body: fx.adminUser({ id: 9, account: 'dave' }) }
    })
    await w.get('[data-testid="user-create"]').trigger('click')
    await w.get('[data-testid="create-account"]').setValue('bad name')
    await w.get('[data-testid="create-password"]').setValue('abcd')
    await w.get('[data-testid="create-dialog"]').trigger('submit')
    expect(w.get('[data-testid="form-error"]').text()).toContain('帳號只能使用')
    await w.get('[data-testid="create-account"]').setValue('dave')
    await w.get('[data-testid="create-password"]').setValue('abc')
    await w.get('[data-testid="create-dialog"]').trigger('submit')
    expect(w.get('[data-testid="form-error"]').text()).toContain('密碼長度')
    expect(calls(f, 'POST', '/api/admin/users')).toHaveLength(0)

    await w.get('[data-testid="create-name"]').setValue(' Dave ')
    await w.get('[data-testid="create-password"]').setValue('init-pass')
    await w.get('[data-testid="create-dialog"]').trigger('submit')
    await flushPromises()
    expect(calls(f, 'POST', '/api/admin/users')[0].body).toEqual({ account: 'dave', displayName: 'Dave', password: 'init-pass' })
    expect(w.find('[data-testid="create-dialog"]').exists()).toBe(false)
    expect(w.get('[data-testid="notice"]').text()).toContain('已新增使用者 dave')
    expect(calls(f, 'GET', '/api/admin/users').length).toBeGreaterThanOrEqual(2) // 重新載入
  })

  it('新增帳號重複：顯示後端訊息、對話框保持開啟', async () => {
    const { w } = await mountView(AdminUsersView, { ...USERS_OK(), 'POST /api/admin/users': { status: 409, body: { detail: '此帳號已存在' } } })
    await w.get('[data-testid="user-create"]').trigger('click')
    await w.get('[data-testid="create-account"]').setValue('alice')
    await w.get('[data-testid="create-password"]').setValue('init-pass')
    await w.get('[data-testid="create-dialog"]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid="form-error"]').text()).toBe('此帳號已存在')
    expect(w.find('[data-testid="create-dialog"]').exists()).toBe(true)
  })

  it('編輯：一般使用者送 displayName 與 isActive；內建 admin 只送 displayName', async () => {
    const { w, f } = await mountView(AdminUsersView, {
      ...USERS_OK(),
      'PATCH /api/admin/users/2': { body: fx.adminUser() },
      'PATCH /api/admin/users/1': { body: fx.adminRow() }
    })
    await w.get('[data-testid="user-row-alice"] [data-testid="user-edit"]').trigger('click')
    await w.get('[data-testid="edit-name"]').setValue('Alice W')
    await w.get('[data-testid="edit-active"]').setValue(false)
    await w.get('[data-testid="edit-dialog"]').trigger('submit')
    await flushPromises()
    expect(calls(f, 'PATCH', '/api/admin/users/2')[0].body).toEqual({ displayName: 'Alice W', isActive: false })

    await w.get('[data-testid="user-row-admin"] [data-testid="user-edit"]').trigger('click')
    expect(w.find('[data-testid="edit-active"]').exists()).toBe(false)
    await w.get('[data-testid="edit-name"]').setValue('Root')
    await w.get('[data-testid="edit-dialog"]').trigger('submit')
    await flushPromises()
    expect(calls(f, 'PATCH', '/api/admin/users/1')[0].body).toEqual({ displayName: 'Root' })
  })

  it('重設密碼：驗證長度；成功送出並提示登入失效', async () => {
    const { w, f } = await mountView(AdminUsersView, { ...USERS_OK(), 'POST /api/admin/users/2/password': { body: { ok: true } } })
    await w.get('[data-testid="user-row-alice"] [data-testid="user-reset"]').trigger('click')
    await w.get('[data-testid="reset-password"]').setValue('ab')
    await w.get('[data-testid="reset-dialog"]').trigger('submit')
    expect(w.get('[data-testid="form-error"]').text()).toContain('密碼長度')
    expect(calls(f, 'POST', '/api/admin/users/2/password')).toHaveLength(0)
    await w.get('[data-testid="reset-password"]').setValue('brand-new')
    await w.get('[data-testid="reset-dialog"]').trigger('submit')
    await flushPromises()
    expect(calls(f, 'POST', '/api/admin/users/2/password')[0].body).toEqual({ newPassword: 'brand-new' })
    expect(w.get('[data-testid="notice"]').text()).toContain('立即失效')
  })

  it('刪除：先確認（說明會一併刪除對應）；取消不送出；確認才送出', async () => {
    const { w, f } = await mountView(AdminUsersView, { ...USERS_OK(), 'DELETE /api/admin/users/2': { status: 204 } })
    await w.get('[data-testid="user-row-alice"] [data-testid="user-delete"]').trigger('click')
    expect(w.get('[data-testid="confirm-dialog"]').text()).toContain('1 組電腦與帳號的對應也會一併刪除')
    await w.get('[data-testid="confirm-cancel"]').trigger('click')
    expect(w.find('[data-testid="confirm-dialog"]').exists()).toBe(false)
    expect(calls(f, 'DELETE', '/api/admin/users/2')).toHaveLength(0)
    await w.get('[data-testid="user-row-alice"] [data-testid="user-delete"]').trigger('click')
    await w.get('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()
    expect(calls(f, 'DELETE', '/api/admin/users/2')).toHaveLength(1)
    expect(w.get('[data-testid="notice"]').text()).toContain('已刪除使用者 alice')
  })

  it('停用：確認後送出 isActive=false；失敗時顯示錯誤', async () => {
    const { w, f } = await mountView(AdminUsersView, { ...USERS_OK(), 'PATCH /api/admin/users/2': { status: 400, body: { detail: '不可停用' } } })
    await w.get('[data-testid="user-row-alice"] [data-testid="user-toggle"]').trigger('click')
    expect(w.get('[data-testid="confirm-dialog"]').text()).toContain('無法登入')
    await w.get('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()
    expect(calls(f, 'PATCH', '/api/admin/users/2')[0].body).toEqual({ isActive: false })
    expect(w.get('[data-testid="form-error"]').text()).toBe('不可停用')
  })
})

// ---------------- 電腦與帳號對應 ----------------

const MACHINE_ROUTES = (): Record<string, Handler> => ({
  ...USERS_OK(),
  'GET /api/admin/known-machines': { body: fx.known() }
})

describe('電腦與帳號對應', () => {
  it('依網址預選使用者並列出其對應；沒有對應時顯示說明', async () => {
    const { w } = await mountView(AdminMachinesView, MACHINE_ROUTES(), '/admin/machines?user=2')
    expect((w.get('[data-testid="user-select"]').element as HTMLSelectElement).value).toBe('2')
    expect(w.get('[data-testid="machine-table"]').text()).toContain('HOST-A')
    await w.get('[data-testid="user-select"]').setValue(3)
    expect(w.get('[data-testid="machine-empty"]').text()).toContain('尚未對應')
  })

  it('新增：驗證不送出；成功送出（去空白）；衝突顯示目前歸屬', async () => {
    const { w, f } = await mountView(
      AdminMachinesView,
      {
        ...MACHINE_ROUTES(),
        'POST /api/admin/users/2/machines': (_u, init) =>
          String(init?.body).includes('TAKEN')
            ? { status: 409, body: { detail: '此電腦名稱與電腦帳號已對應給其他使用者（目前歸屬：bob）' } }
            : { status: 201, body: fx.adminUser() }
      },
      '/admin/machines?user=2'
    )
    await w.get('[data-testid="add-host"]').setValue('  ')
    await w.get('[data-testid="add-osuser"]').setValue('x')
    await w.get('[data-testid="machine-add-form"]').trigger('submit')
    expect(w.get('[data-testid="action-error"]').text()).toContain('電腦名稱不可為空')
    expect(calls(f, 'POST', '/api/admin/users/2/machines')).toHaveLength(0)

    await w.get('[data-testid="add-host"]').setValue('TAKEN-PC')
    await w.get('[data-testid="add-osuser"]').setValue('x')
    await w.get('[data-testid="machine-add-form"]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid="action-error"]').text()).toContain('目前歸屬：bob')

    await w.get('[data-testid="add-host"]').setValue('  PC-NEW ')
    await w.get('[data-testid="add-osuser"]').setValue('neo')
    await w.get('[data-testid="machine-add-form"]').trigger('submit')
    await flushPromises()
    expect(calls(f, 'POST', '/api/admin/users/2/machines').at(-1)?.body).toEqual({ hostname: 'PC-NEW', osUser: 'neo' })
    expect(w.get('[data-testid="notice"]').text()).toContain('已為 alice 新增對應')
  })

  it('編輯：以 PUT 送出新值', async () => {
    const { w, f } = await mountView(
      AdminMachinesView,
      { ...MACHINE_ROUTES(), 'PUT /api/admin/machines/11': { body: fx.adminUser() } },
      '/admin/machines?user=2'
    )
    await w.get('[data-testid="machine-edit"]').trigger('click')
    await w.get('[data-testid="edit-host"]').setValue('HOST-A2')
    await w.get('[data-testid="edit-save"]').trigger('click')
    await flushPromises()
    expect(calls(f, 'PUT', '/api/admin/machines/11')[0].body).toEqual({ hostname: 'HOST-A2', osUser: 'alice' })
  })

  it('刪除：確認後才送出；說明不影響 AgentMonitor 資料', async () => {
    const { w, f } = await mountView(
      AdminMachinesView,
      { ...MACHINE_ROUTES(), 'DELETE /api/admin/machines/11': { status: 204 } },
      '/admin/machines?user=2'
    )
    await w.get('[data-testid="machine-delete"]').trigger('click')
    expect(w.get('[data-testid="confirm-dialog"]').text()).toContain('AgentMonitor 的資料不受影響')
    expect(calls(f, 'DELETE', '/api/admin/machines/11')).toHaveLength(0)
    await w.get('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()
    expect(calls(f, 'DELETE', '/api/admin/machines/11')).toHaveLength(1)
  })

  it('資料庫出現過的（電腦, 帳號）：未對應排前面；指派需先選使用者；成功送出', async () => {
    const { w, f } = await mountView(
      AdminMachinesView,
      { ...MACHINE_ROUTES(), 'POST /api/admin/users/3/machines': { status: 201, body: fx.adminUser({ id: 3 }) } },
      '/admin/machines?user=2'
    )
    const rows = w.findAll('[data-testid="known-table"] tbody tr')
    expect(rows[0].text()).toContain('HOST-B')
    expect(rows[0].find('[data-testid="known-unmapped"]').exists()).toBe(true)
    expect(rows[1].text()).toContain('alice') // 已對應者顯示歸屬
    await rows[0].get('[data-testid="assign-submit"]').trigger('click')
    expect(w.get('[data-testid="action-error"]').text()).toContain('請先選擇')
    expect(calls(f, 'POST', '/api/admin/users/3/machines')).toHaveLength(0)
    await rows[0].get('[data-testid="assign-select"]').setValue('3')
    await rows[0].get('[data-testid="assign-submit"]').trigger('click')
    await flushPromises()
    expect(calls(f, 'POST', '/api/admin/users/3/machines')[0].body).toEqual({ hostname: 'HOST-B', osUser: 'carol' })
  })

  it('載入失敗顯示訊息', async () => {
    const { w } = await mountView(AdminMachinesView, {
      'GET /api/admin/users': { status: 500, body: { detail: '壞了' } },
      'GET /api/admin/known-machines': { body: [] }
    })
    expect(w.get('[data-testid="load-error"]').text()).toBe('壞了')
  })
})

// ---------------- 全體統計 ----------------

describe('全體統計', () => {
  const ROUTES = (): Record<string, Handler> => ({ 'GET /api/admin/stats/summary': { body: fx.adminSummary() } })

  it('顯示全體彙總與依使用者／電腦／電腦帳號／模型拆分，並提示未對應', async () => {
    const { w, f } = await mountView(AdminStatsView, ROUTES())
    const p = params(calls(f, 'GET', '/api/admin/stats/summary')[0].url)
    expect(p.range).toBe('7d')
    expect(p.tz).toBeTruthy()
    expect(w.text()).toContain('11,100')
    expect(w.get('[data-testid="usage-user-alice"]').text()).toContain('alice')
    expect(w.get('[data-testid="usage-user-unassigned"]').text()).toContain('未對應')
    expect(w.get('[data-testid="unassigned-warning"]').text()).toContain('尚未對應')
    expect(w.findAll('[data-testid="machine-usage-table"] tbody tr')).toHaveLength(2)
    expect(w.findAll('[data-testid="identity-table"] tbody tr')).toHaveLength(2)
    expect(w.find('[data-testid="model-usage-table"]').exists()).toBe(true)
    expect(w.find('[data-testid="split-card"]').exists()).toBe(true)
    expect(w.find('[data-testid="skill-card"]').exists()).toBe(true)
  })

  it('切換範圍、Agent、管理者範圍篩選都會重新載入並帶參數', async () => {
    const { w, f } = await mountView(AdminStatsView, ROUTES())
    const n = () => calls(f, 'GET', '/api/admin/stats/summary').length
    const base = n()
    await w.get('[data-testid="range-30d"]').trigger('click')
    await flushPromises()
    expect(n()).toBe(base + 1)
    expect(params(calls(f, 'GET', '/api/admin/stats/summary').at(-1)!.url).range).toBe('30d')
    setAgentFilter('codex')
    await flushPromises()
    expect(params(calls(f, 'GET', '/api/admin/stats/summary').at(-1)!.url).source).toBe('codex')
    adminScope.user = '2'
    adminScope.hostname = 'HOST-A'
    await flushPromises()
    const last = params(calls(f, 'GET', '/api/admin/stats/summary').at(-1)!.url)
    expect(last).toMatchObject({ user: '2', hostname: 'HOST-A', source: 'codex', range: '30d' })
  })

  it('沒有資料時提示；後端錯誤顯示訊息', async () => {
    const base = fx.adminSummary()
    const emptySummary = { ...base, tokens: { ...base.tokens, messages: 0, total: 0 }, byUser: [], byMachine: [], identities: [], bySource: [] }
    const a = await mountView(AdminStatsView, { 'GET /api/admin/stats/summary': { body: emptySummary } })
    expect(a.w.find('[data-testid="empty-hint"]').exists()).toBe(true)
    a.w.unmount()
    const b = await mountView(AdminStatsView, { 'GET /api/admin/stats/summary': { status: 403, body: { detail: '需要系統管理者權限' } } })
    expect(b.w.get('[data-testid="load-error"]').text()).toBe('需要系統管理者權限')
  })
})
