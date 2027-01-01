// 瀏覽器「上一頁／下一頁」可能從 back-forward cache 原封不動還原整個頁面（含登出前的畫面與資料）。
// 還原時（pageshow 且 persisted）重新向後端確認登入狀態：已失效就清除並導向登入頁。
import type { Router } from 'vue-router'
import { clearSession, loadSession } from './session'

export function createPageRestoreHandler(router: Router): (e: { persisted?: boolean }) => Promise<void> {
  return async (e) => {
    if (!e.persisted) return
    const user = await loadSession()
    if (user) return
    clearSession()
    const here = router.currentRoute.value
    if (!here.meta.public) await router.replace({ name: 'login', query: { redirect: here.fullPath } })
  }
}
