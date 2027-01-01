import { createRouter, createWebHashHistory } from 'vue-router'
import { isAdminUnlocked, lockAdmin } from '../admin-lock'

export const routes = [
  { path: '/', redirect: '/today' },
  { path: '/today', name: 'today', component: () => import('../views/TodayView.vue'), meta: { label: '今日總覽', icon: 'dashboard' } },
  { path: '/projects', name: 'projects', component: () => import('../views/ProjectsView.vue'), meta: { label: '專案統計', icon: 'folder' } },
  { path: '/skills', name: 'skills', component: () => import('../views/SkillsView.vue'), meta: { label: 'SKILL 與時段', icon: 'zap' } },
  { path: '/history', name: 'history', component: () => import('../views/HistoryView.vue'), meta: { label: '提問歷史', icon: 'history' } },
  { path: '/outputs', name: 'outputs', component: () => import('../views/OutputsView.vue'), meta: { label: 'Session 產出', icon: 'file' } },
  { path: '/settings', name: 'settings', component: () => import('../views/SettingsView.vue'), meta: { label: '設定', icon: 'sliders', hidden: true } }
]

export const router = createRouter({
  // Electron 以 file:// 載入，使用 hash 模式
  history: createWebHashHistory(),
  routes
})

// 「設定」需先通過管理者密碼驗證（由使用者選單開啟）；離開設定頁即重新上鎖
router.beforeEach((to, from) => {
  if (to.name === 'settings' && !isAdminUnlocked()) return { name: 'today' }
  if (from.name === 'settings' && to.name !== 'settings') lockAdmin()
})
