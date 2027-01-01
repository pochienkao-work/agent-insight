import { createApp } from 'vue'
import App from './app/App.vue'
import { setUnauthorizedHandler } from './app/api'
import { createPageRestoreHandler } from './app/page-restore'
import { router } from './app/router'
import { clearSession } from './app/session'
import './app/styles.css'

// 工作階段失效（被登出、被停用、密碼被重設）：清除狀態並回到登入頁，登入後導回原頁面
setUnauthorizedHandler(() => {
  clearSession()
  const here = router.currentRoute.value
  if (!here.meta.public) void router.replace({ name: 'login', query: { redirect: here.fullPath } })
})

// 登出後按「上一頁」可能由瀏覽器快取還原舊畫面：還原時重新確認登入狀態
window.addEventListener('pageshow', (e) => void createPageRestoreHandler(router)(e))

createApp(App).use(router).mount('#app')
