import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import App from '../src/app/App.vue'
import ScopeFilter from '../src/app/components/ScopeFilter.vue'
import { adminScope, resetScope, scopeKey, scopeParams } from '../src/app/scope-filter'
import { currentUser } from '../src/app/session'
import { ADMIN, USER, makeRouter, mockFetch, resetSession } from './helpers'
import * as fx from './fixtures'

const USERS = [
  { id: 2, account: 'alice', displayName: 'Alice', role: 'user', isActive: true, createdAt: '2026-10-21T00:00:00Z', machines: [] },
  { id: 3, account: 'bob', displayName: '', role: 'user', isActive: true, createdAt: '2026-10-21T00:00:00Z', machines: [] }
]
const KNOWN = [
  { hostname: 'HOST-B', osUser: 'carol', sessions: 2, lastSeen: null, owner: null },
  { hostname: 'HOST-A', osUser: 'alice', sessions: 1, lastSeen: null, owner: 'alice' },
  { hostname: 'HOST-A', osUser: 'bob', sessions: 1, lastSeen: null, owner: null }
]

beforeEach(() => {
  resetSession()
  resetScope()
})

describe('管理者範圍篩選', () => {
  it('scopeParams：管理者才送出；一般使用者永遠為空', () => {
    adminScope.user = '2'
    adminScope.hostname = 'HOST-A'
    currentUser.value = USER
    expect(scopeParams()).toEqual({})
    expect(scopeKey.value).toBe('')
    currentUser.value = ADMIN
    expect(scopeParams()).toEqual({ user: 2, hostname: 'HOST-A' })
    expect(scopeKey.value).toBe('2|HOST-A')
    resetScope()
    expect(scopeParams()).toEqual({ user: undefined, hostname: undefined })
  })

  it('載入使用者與電腦清單（電腦名稱去重排序），可選取與清除', async () => {
    mockFetch({ 'GET /api/admin/users': { body: USERS }, 'GET /api/admin/known-machines': { body: KNOWN } })
    currentUser.value = ADMIN
    const w = mount(ScopeFilter)
    await flushPromises()
    const users = w.findAll('[data-testid="scope-user"] option').map((o) => o.text())
    expect(users).toEqual(['全部', 'Alice（alice）', 'bob（bob）'])
    expect(w.findAll('[data-testid="scope-host"] option').map((o) => o.text())).toEqual(['全部', 'HOST-A', 'HOST-B'])
    expect(w.find('[data-testid="scope-reset"]').exists()).toBe(false)
    await w.get('[data-testid="scope-user"]').setValue('3')
    await w.get('[data-testid="scope-host"]').setValue('HOST-A')
    expect(adminScope).toMatchObject({ user: '3', hostname: 'HOST-A' })
    await w.get('[data-testid="scope-reset"]').trigger('click')
    expect(adminScope).toMatchObject({ user: '', hostname: '' })
  })

  it('清單載入失敗時顯示訊息', async () => {
    mockFetch({ 'GET /api/admin/users': { status: 500, body: { detail: '壞了' } }, 'GET /api/admin/known-machines': { body: [] } })
    currentUser.value = ADMIN
    const w = mount(ScopeFilter)
    await flushPromises()
    expect(w.get('[role="alert"]').text()).toBe('壞了')
  })
})

describe('版面中的範圍篩選與提示', () => {
  async function boot(me: typeof USER | typeof ADMIN) {
    mockFetch({
      'GET /api/auth/me': { body: me }, 'GET /api/admin/users': { body: USERS }, 'GET /api/admin/known-machines': { body: KNOWN },
      'GET /api/data/overview': { body: fx.overview() }
    })
    const router = makeRouter()
    router.push('/today')
    await router.isReady()
    const w = mount(App, { global: { plugins: [router] } })
    await flushPromises()
    return w
  }

  it('管理者在查詢頁看到範圍篩選；一般使用者看不到', async () => {
    const a = await boot(ADMIN)
    expect(a.find('[data-testid="scope-filter"]').exists()).toBe(true)
    a.unmount()
    resetSession()
    const u = await boot(USER)
    expect(u.find('[data-testid="scope-filter"]').exists()).toBe(false)
    u.unmount()
  })

  it('一般使用者沒有任何對應時，查詢頁顯示提示；有對應或管理者則不顯示', async () => {
    const none = await boot({ ...USER, machines: [] })
    expect(none.find('[data-testid="no-machine-banner"]').exists()).toBe(true)
    none.unmount()
    resetSession()
    const some = await boot(USER)
    expect(some.find('[data-testid="no-machine-banner"]').exists()).toBe(false)
    some.unmount()
    resetSession()
    const admin = await boot({ ...ADMIN, machines: [] })
    expect(admin.find('[data-testid="no-machine-banner"]').exists()).toBe(false)
    admin.unmount()
  })
})
