import { vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { authGuard, routes } from '../src/app/router'
import { clearSession, sessionChecked } from '../src/app/session'
import { setUnauthorizedHandler } from '../src/app/api'
import type { AuthUser } from '../src/shared/web'

export const USER: AuthUser = {
  id: 2, account: 'alice', displayName: 'Alice', role: 'user', defaultPassword: false,
  machines: [{ hostname: 'HOST-A', osUser: 'alice' }]
}
export const ADMIN: AuthUser = {
  id: 1, account: 'admin', displayName: '系統管理者', role: 'admin', defaultPassword: false, machines: []
}

export interface MockResponse {
  status?: number
  body?: unknown
}
export type Handler = MockResponse | ((url: string, init?: RequestInit) => MockResponse)

/** 以路徑（含查詢字串前綴）對應回應的簡易 fetch 模擬；未對應的請求視為 404 */
export function mockFetch(routes: Record<string, Handler>) {
  const calls: { url: string; method: string; body?: unknown }[] = []
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const key = `${method} ${url}`
    const hit = Object.keys(routes).find((k) => key === k || key.startsWith(k + '?'))
    const h = hit ? routes[hit] : { status: 404, body: { detail: '找不到' } }
    const r = typeof h === 'function' ? h(url, init) : h
    const status = r.status ?? 200
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (r.body === undefined) throw new Error('no body')
        return r.body
      }
    } as Response
  })
  globalThis.fetch = fn as unknown as typeof fetch
  return { fn, calls }
}

export function makeRouter() {
  const router = createRouter({ history: createMemoryHistory(), routes })
  router.beforeEach(authGuard)
  return router
}

export function resetSession() {
  clearSession()
  sessionChecked.value = false
  setUnauthorizedHandler(null)
}
