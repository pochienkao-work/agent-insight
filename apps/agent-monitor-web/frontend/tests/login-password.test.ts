import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ChangePasswordView from '../src/app/views/ChangePasswordView.vue'
import LoginView from '../src/app/views/LoginView.vue'
import MyComputerView from '../src/app/views/MyComputerView.vue'
import { currentUser } from '../src/app/session'
import { ADMIN, USER, makeRouter, mockFetch, resetSession } from './helpers'

beforeEach(() => resetSession())

async function mountLogin(query = '') {
  const router = makeRouter()
  router.push('/login' + query)
  await router.isReady()
  const w = mount(LoginView, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

describe('登入頁', () => {
  it('空白輸入不送出請求並提示', async () => {
    const f = mockFetch({ 'GET /api/auth/me': { status: 401 } })
    const { w } = await mountLogin()
    f.fn.mockClear()
    await w.get('[data-testid="login-form"]').trigger('submit')
    expect(w.get('[data-testid="login-error"]').text()).toBe('請輸入帳號與密碼')
    expect(f.fn).not.toHaveBeenCalled()
  })

  it('登入成功：導向首頁並設定使用者', async () => {
    const f = mockFetch({ 'GET /api/auth/me': { status: 401 }, 'POST /api/auth/login': { body: USER } })
    const { w, router } = await mountLogin()
    await w.get('[data-testid="login-account"]').setValue('  alice ')
    await w.get('[data-testid="login-password"]').setValue('pw')
    await w.get('[data-testid="login-form"]').trigger('submit')
    await flushPromises()
    expect(f.calls.find((c) => c.url === '/api/auth/login')?.body).toEqual({ account: 'alice', password: 'pw' })
    expect(currentUser.value?.account).toBe('alice')
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('today'))
  })

  it('登入成功後導回原本要去的頁面；不合法的 redirect 一律回首頁', async () => {
    mockFetch({ 'GET /api/auth/me': { status: 401 }, 'POST /api/auth/login': { body: ADMIN } })
    const ok = await mountLogin('?redirect=/admin/users')
    await ok.w.get('[data-testid="login-account"]').setValue('admin')
    await ok.w.get('[data-testid="login-password"]').setValue('x')
    await ok.w.get('[data-testid="login-form"]').trigger('submit')
    await flushPromises()
    await vi.waitFor(() => expect(ok.router.currentRoute.value.name).toBe('admin-users'))

    resetSession()
    mockFetch({ 'GET /api/auth/me': { status: 401 }, 'POST /api/auth/login': { body: USER } })
    const bad = await mountLogin('?redirect=//evil.com')
    await bad.w.get('[data-testid="login-account"]').setValue('alice')
    await bad.w.get('[data-testid="login-password"]').setValue('x')
    await bad.w.get('[data-testid="login-form"]').trigger('submit')
    await flushPromises()
    await vi.waitFor(() => expect(bad.router.currentRoute.value.name).toBe('today'))
  })

  it('登入失敗：顯示後端訊息、清空密碼、仍停留登入頁、不觸發登入失效處理', async () => {
    mockFetch({ 'GET /api/auth/me': { status: 401 }, 'POST /api/auth/login': { status: 401, body: { detail: '帳號或密碼不正確' } } })
    const { w, router } = await mountLogin()
    await w.get('[data-testid="login-account"]').setValue('alice')
    await w.get('[data-testid="login-password"]').setValue('wrong')
    await w.get('[data-testid="login-form"]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid="login-error"]').text()).toBe('帳號或密碼不正確')
    expect((w.get('[data-testid="login-password"]').element as HTMLInputElement).value).toBe('')
    expect(router.currentRoute.value.name).toBe('login')
    expect(currentUser.value).toBeNull()
  })
})

describe('變更密碼頁', () => {
  async function mountPw(extra: Record<string, { status?: number; body?: unknown }> = {}) {
    currentUser.value = USER
    const f = mockFetch({ 'GET /api/auth/me': { body: USER }, 'POST /api/auth/password': { body: { ok: true } }, ...extra })
    const w = mount(ChangePasswordView)
    const set = async (c: string, n: string, k: string) => {
      await w.get('[data-testid="pw-current"]').setValue(c)
      await w.get('[data-testid="pw-new"]').setValue(n)
      await w.get('[data-testid="pw-confirm"]').setValue(k)
      await w.get('[data-testid="password-form"]').trigger('submit')
      await flushPromises()
    }
    return { w, f, set }
  }

  it('前端驗證：缺目前密碼、過短、與舊密碼相同、兩次不一致', async () => {
    const { w, f, set } = await mountPw()
    const posts = () => f.calls.filter((c) => c.url === '/api/auth/password').length
    await set('', 'newpass1', 'newpass1')
    expect(w.get('[data-testid="pw-error"]').text()).toBe('請輸入目前密碼')
    await set('old-pw', 'abc', 'abc')
    expect(w.get('[data-testid="pw-error"]').text()).toContain('4 到 128')
    await set('same-pw', 'same-pw', 'same-pw')
    expect(w.get('[data-testid="pw-error"]').text()).toBe('新密碼不可與目前密碼相同')
    await set('old-pw', 'newpass1', 'newpass2')
    expect(w.get('[data-testid="pw-error"]').text()).toBe('兩次輸入的新密碼不一致')
    expect(posts()).toBe(0)
  })

  it('成功：送出正確內容、顯示成功並清空欄位', async () => {
    const { w, f, set } = await mountPw()
    await set('old-pw', 'newpass1', 'newpass1')
    expect(f.calls.find((c) => c.url === '/api/auth/password')?.body).toEqual({ currentPassword: 'old-pw', newPassword: 'newpass1' })
    expect(w.find('[data-testid="pw-ok"]').exists()).toBe(true)
    expect((w.get('[data-testid="pw-new"]').element as HTMLInputElement).value).toBe('')
  })

  it('後端拒絕（目前密碼不正確）：顯示訊息、不顯示成功', async () => {
    const { w, set } = await mountPw({ 'POST /api/auth/password': { status: 400, body: { detail: '目前密碼不正確' } } })
    await set('wrong', 'newpass1', 'newpass1')
    expect(w.get('[data-testid="pw-error"]').text()).toBe('目前密碼不正確')
    expect(w.find('[data-testid="pw-ok"]').exists()).toBe(false)
  })
})

describe('我的電腦頁（FR-03）', () => {
  it('列出所屬的電腦名稱與帳號', () => {
    currentUser.value = { ...USER, machines: [{ hostname: 'HOST-A', osUser: 'alice' }, { hostname: 'PC-2', osUser: 'al' }] }
    const w = mount(MyComputerView)
    expect(w.findAll('[data-testid="my-machines"] tbody tr')).toHaveLength(2)
    expect(w.text()).toContain('HOST-A')
    expect(w.text()).toContain('PC-2')
    expect(w.find('[data-testid="my-machines-empty"]').exists()).toBe(false)
  })

  it('沒有對應時顯示提示', () => {
    currentUser.value = { ...USER, machines: [] }
    const w = mount(MyComputerView)
    expect(w.get('[data-testid="my-machines-empty"]').text()).toContain('尚未設定對應')
    expect(w.find('table').exists()).toBe(false)
  })
})
