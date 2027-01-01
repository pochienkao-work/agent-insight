// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import App from '../src/renderer/App.vue'

const KEY = 'agent-monitor:sidebar-collapsed'
const stub = { template: '<div />' }

async function mountApp() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: stub },
      { path: '/today', component: stub, meta: { label: '今日總覽' } },
      { path: '/projects', component: stub, meta: { label: '專案統計' } },
      { path: '/skills', component: stub },
      { path: '/history', component: stub },
      { path: '/outputs', component: stub }
    ]
  })
  await router.push('/today')
  const w = mount(App, { global: { plugins: [router] } })
  await flushPromises()
  return w
}

beforeEach(() => {
  localStorage.clear()
  ;(window as any).api = {
    getStatus: vi.fn().mockResolvedValue({ version: '0.0.0', warnings: [] }),
    getDbState: vi.fn().mockResolvedValue({ status: 'ready', attempt: 0, maxAttempts: 0 }),
    onDbState: vi.fn(() => () => {}),
    retryDatabase: vi.fn()
  }
})

describe('側欄縮合', () => {
  it('預設展開，點擊切換鈕後縮合並記住狀態', async () => {
    const w = await mountApp()
    const side = w.get('[data-testid=sidebar]')
    expect(side.classes()).not.toContain('collapsed')

    await w.get('[data-testid=sidebar-toggle]').trigger('click')
    expect(side.classes()).toContain('collapsed')
    expect(w.get('[data-testid=sidebar-toggle]').attributes('aria-expanded')).toBe('false')
    expect(localStorage.getItem(KEY)).toBe('1')
    // 導覽連結文字仍在 DOM，並以 title 提供完整名稱
    const titles = w.findAll('nav a').map((a) => a.attributes('title'))
    expect(titles).toHaveLength(5)
    expect(titles[0]).toBe('今日總覽')
    // 每個導覽項皆有 icon 與文字（縮合時僅以 CSS 隱藏文字）
    for (const a of w.findAll('nav a')) {
      expect(a.find('svg.nav-icon path').attributes('d')).toBeTruthy()
      expect(a.find('.nav-label').text()).not.toBe('')
    }

    await w.get('[data-testid=sidebar-toggle]').trigger('click')
    expect(side.classes()).not.toContain('collapsed')
    expect(localStorage.getItem(KEY)).toBe('0')
  })

  it('重新開啟時還原上次的縮合狀態', async () => {
    localStorage.setItem(KEY, '1')
    const w = await mountApp()
    expect(w.get('[data-testid=sidebar]').classes()).toContain('collapsed')
  })
})
