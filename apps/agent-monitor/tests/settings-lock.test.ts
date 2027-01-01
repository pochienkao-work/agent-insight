// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { lockAdmin } from '../src/renderer/admin-lock'
import App from '../src/renderer/App.vue'
import { router as realRouter } from '../src/renderer/router'

const stub = { template: '<div />' }
const ok = <T,>(data: T) => ({ ok: true as const, data })

async function mountApp() {
  // 假元件 + 記憶體歷史；守衛行為另以正式路由驗證
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/today' },
      { path: '/today', name: 'today', component: stub },
      { path: '/settings', name: 'settings', component: stub }
    ]
  })
  const { isAdminUnlocked } = await import('../src/renderer/admin-lock')
  router.beforeEach((to, from) => {
    if (to.name === 'settings' && !isAdminUnlocked()) return { name: 'today' }
    if (from.name === 'settings' && to.name !== 'settings') lockAdmin()
  })
  await router.push('/today')
  const w = mount(App, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

let verify: ReturnType<typeof vi.fn>
beforeEach(() => {
  lockAdmin()
  localStorage.clear()
  verify = vi.fn().mockResolvedValue(ok(true))
  ;(window as any).api = {
    getStatus: vi.fn().mockResolvedValue({ version: '0.0.0', warnings: [] }),
    getDbState: vi.fn().mockResolvedValue({ status: 'ready', attempt: 0, maxAttempts: 0 }),
    onDbState: vi.fn(() => () => {}),
    retryDatabase: vi.fn(),
    verifyAdminPassword: verify
  }
})

async function openUnlock(w: Awaited<ReturnType<typeof mountApp>>['w']) {
  await w.get('[data-testid=user-button]').trigger('click')
  await w.get('[data-testid=user-settings]').trigger('click')
}
async function submit(w: Awaited<ReturnType<typeof mountApp>>['w'], pw: string) {
  await w.get('[data-testid=unlock-password]').setValue(pw)
  await w.get('[data-testid=unlock-dialog]').trigger('submit')
  await flushPromises()
}

describe('設定入口與密碼驗證', () => {
  it('左側導覽沒有「設定」，使用者選單有「設定」', async () => {
    const { w } = await mountApp()
    expect(w.findAll('nav a').map((a) => a.text())).not.toContain('設定')
    await w.get('[data-testid=user-button]').trigger('click')
    expect(w.get('[data-testid=user-settings]').text()).toBe('設定')
  })

  it('正確密碼：進入設定頁；離開後重新上鎖', async () => {
    const { w, router } = await mountApp()
    await openUnlock(w)
    await submit(w, '#6225')
    expect(verify).toHaveBeenCalledWith('#6225')
    expect(router.currentRoute.value.name).toBe('settings')
    expect(w.find('[data-testid=unlock-dialog]').exists()).toBe(false)

    await router.push('/today')
    await router.push('/settings')
    expect(router.currentRoute.value.name).toBe('today')
  })

  it('錯誤密碼：留在原頁、顯示錯誤、對話框不關閉', async () => {
    verify.mockResolvedValue(ok(false))
    const { w, router } = await mountApp()
    await openUnlock(w)
    await submit(w, 'bad')
    expect(router.currentRoute.value.name).toBe('today')
    expect(w.get('[data-testid=unlock-error]').text()).toContain('密碼不正確')
  })

  it('鎖定中（BUSY）顯示伺服端訊息；取消可關閉對話框', async () => {
    verify.mockResolvedValue({ ok: false, error: { code: 'BUSY', message: '密碼錯誤次數過多，請於 30 秒後再試' } })
    const { w } = await mountApp()
    await openUnlock(w)
    await submit(w, 'x')
    expect(w.get('[data-testid=unlock-error]').text()).toContain('30 秒')
    await w.get('[data-testid=unlock-cancel]').trigger('click')
    expect(w.find('[data-testid=unlock-dialog]').exists()).toBe(false)
  })

  it('正式路由：未解鎖直接進入 /settings 會被導回今日總覽', async () => {
    await realRouter.push('/settings')
    expect(realRouter.currentRoute.value.name).toBe('today')
  })
})
