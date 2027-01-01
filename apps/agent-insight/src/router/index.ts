import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import { isAdminUnlocked, lockAdmin } from '../admin-lock'

export const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/today' },
  { path: '/today', name: 'today', component: () => import('../views/TodayView.vue'), meta: { label: 'Today', icon: 'dashboard' } },
  { path: '/conversations', name: 'conversations', component: () => import('../views/ConversationsView.vue'), meta: { label: 'Conversations', icon: 'history' } },
  { path: '/projects', name: 'projects', component: () => import('../views/ProjectsView.vue'), meta: { label: 'Projects', icon: 'folder' } },
  { path: '/skills', name: 'skills', component: () => import('../views/SkillsView.vue'), meta: { label: 'Skills & Hours', icon: 'zap' } },
  { path: '/settings', name: 'settings', component: () => import('../views/SettingsView.vue'), meta: { label: 'Settings', icon: 'sliders', hidden: true } }
]

export const router = createRouter({ history: createWebHashHistory(), routes })

router.beforeEach((to) => (to.name === 'settings' && !isAdminUnlocked() ? '/today' : true))
// 離開設定頁即上鎖
router.afterEach((to, from) => {
  if (from.name !== 'settings' || to.name === 'settings') return
  lockAdmin()
  void window.api.lockAdmin()
})
