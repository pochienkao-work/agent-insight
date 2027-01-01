import { beforeEach, describe, expect, it } from 'vitest'
import { createPageRestoreHandler } from '../src/app/page-restore'
import { currentUser, sessionChecked } from '../src/app/session'
import { ADMIN, USER, makeRouter, mockFetch, resetSession } from './helpers'

beforeEach(() => resetSession())

async function setup(me: { status: number; body?: unknown }, at = '/conversations') {
  const f = mockFetch({ 'GET /api/auth/me': me })
  currentUser.value = USER // 頁面被還原前，記憶體中仍是登出前的登入狀態
  sessionChecked.value = true
  const router = makeRouter()
  router.push(at)
  await router.isReady()
  return { f, router, handler: createPageRestoreHandler(router) }
}

describe('由瀏覽器快取還原頁面（登出後按上一頁）', () => {
  it('不是快取還原（一般載入）：不做任何事', async () => {
    const { f, handler } = await setup({ status: 401 })
    await handler({ persisted: false })
    expect(f.calls).toHaveLength(0)
    expect(currentUser.value).not.toBeNull()
  })

  it('還原時登入已失效：清除狀態並導向登入頁、記住原頁面', async () => {
    const { handler, router } = await setup({ status: 401 })
    await handler({ persisted: true })
    expect(currentUser.value).toBeNull()
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/conversations')
  })

  it('還原時登入仍有效：更新使用者資料、停留原頁', async () => {
    const { handler, router } = await setup({ status: 200, body: ADMIN })
    await handler({ persisted: true })
    expect(currentUser.value?.account).toBe('admin')
    expect(router.currentRoute.value.path).toBe('/conversations')
  })

  it('已在登入頁時不再重複導向', async () => {
    const { handler, router } = await setup({ status: 401 }, '/login')
    // 守衛會把「已登入者」從登入頁導走；這裡模擬已清除狀態後停在登入頁
    currentUser.value = null
    await router.push('/login')
    await handler({ persisted: true })
    expect(router.currentRoute.value.name).toBe('login')
  })
})
