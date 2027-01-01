import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { currentUser, isAdmin, loadSession, sessionChecked } from './session'

export type NavSection = 'data' | 'coach' | 'account' | 'admin' | 'admin_coach'

declare module 'vue-router' {
  interface RouteMeta {
    label?: string
    icon?: string
    section?: NavSection
    /** 只有管理者可進入 */
    admin?: boolean
    /** 不需登入 */
    public?: boolean
    /** 顯示頂端的 Agent 切換器 */
    agentFilter?: boolean
  }
}

/** 登入後導回的位置：只接受站內路徑，避免被導向外部網址 */
export function safeRedirect(v: unknown): string {
  return typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') ? v : '/today'
}

export const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/today' },
  { path: '/login', name: 'login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
  { path: '/today', name: 'today', component: () => import('./views/TodayView.vue'), meta: { label: '今日總覽', icon: 'dashboard', section: 'data', agentFilter: true } },
  { path: '/projects', name: 'projects', component: () => import('./views/ProjectsView.vue'), meta: { label: '專案統計', icon: 'folder', section: 'data', agentFilter: true } },
  { path: '/skills', name: 'skills', component: () => import('./views/SkillsView.vue'), meta: { label: 'SKILL 與時段', icon: 'zap', section: 'data', agentFilter: true } },
  { path: '/history', name: 'history', component: () => import('./views/HistoryView.vue'), meta: { label: '提問歷史', icon: 'history', section: 'data', agentFilter: true } },
  { path: '/outputs', name: 'outputs', component: () => import('./views/OutputsView.vue'), meta: { label: 'Session 產出', icon: 'file', section: 'data', agentFilter: true } },
  { path: '/coach', name: 'coach-dashboard', component: () => import('./views/CoachDashboardView.vue'), meta: { label: '協作總覽', icon: 'dashboard', section: 'coach' } },
  { path: '/coach/reports', name: 'coach-reports', component: () => import('./views/CoachReportsView.vue'), meta: { label: '報告', icon: 'file', section: 'coach' } },
  { path: '/coach/skills', name: 'coach-skills', component: () => import('./views/SkillIntelligenceView.vue'), meta: { label: 'Skill 建議', icon: 'zap', section: 'coach' } },
  { path: '/coach/improve', name: 'coach-improve', component: () => import('./views/ImproveCoachView.vue'), meta: { label: '改善教練', icon: 'zap', section: 'coach' } },
  { path: '/coach/evidence', name: 'coach-evidence', component: () => import('./views/EvidenceExplorerView.vue'), meta: { label: '行為證據', icon: 'history', section: 'coach' } },
  { path: '/my-computer', name: 'my-computer', component: () => import('./views/MyComputerView.vue'), meta: { label: '我的電腦', icon: 'monitor', section: 'account' } },
  { path: '/password', name: 'password', component: () => import('./views/ChangePasswordView.vue'), meta: { label: '變更密碼', icon: 'key', section: 'account' } },
  { path: '/admin/stats', name: 'admin-stats', component: () => import('./views/AdminStatsView.vue'), meta: { label: '全體統計', icon: 'chart', section: 'admin', admin: true, agentFilter: true } },
  { path: '/admin/users', name: 'admin-users', component: () => import('./views/AdminUsersView.vue'), meta: { label: '使用者管理', icon: 'users', section: 'admin', admin: true } },
  { path: '/admin/machines', name: 'admin-machines', component: () => import('./views/AdminMachinesView.vue'), meta: { label: '電腦與帳號對應', icon: 'link', section: 'admin', admin: true } },
  { path: '/admin/pricing', name: 'admin-pricing', component: () => import('./views/AdminPricingView.vue'), meta: { label: '模型單價與保存期限', icon: 'chart', section: 'admin', admin: true } },
  { path: '/admin/coach-teams', name: 'admin-coach-teams', component: () => import('./views/AdminCoachTeamsView.vue'), meta: { label: '團隊與身分管理', icon: 'users', section: 'admin_coach', admin: true } },
  { path: '/admin/coach-runs', name: 'admin-coach-runs', component: () => import('./views/AdminCoachRunsView.vue'), meta: { label: '分析批次管理', icon: 'chart', section: 'admin_coach', admin: true } },
  { path: '/admin/coach-feasibility', name: 'admin-coach-feasibility', component: () => import('./views/AdminCoachFeasibilityView.vue'), meta: { label: '資料可行性矩陣', icon: 'link', section: 'admin_coach', admin: true } },
  { path: '/admin/coach-engine', name: 'admin-coach-engine', component: () => import('./views/AdminCoachEngineView.vue'), meta: { label: '規則與 LLM 管理', icon: 'zap', section: 'admin_coach', admin: true } },
  { path: '/admin/coach-review', name: 'admin-coach-review', component: () => import('./views/AdminCoachReviewView.vue'), meta: { label: '人工抽樣審閱', icon: 'file', section: 'admin_coach', admin: true } },
  { path: '/:pathMatch(.*)*', redirect: '/today' }
]

/** 路由守衛：未登入導向登入頁（記住原本要去的頁面）；非管理者不得進入管理畫面；已登入不再停留登入頁 */
export async function authGuard(to: { meta: { public?: boolean; admin?: boolean }; fullPath: string; name?: unknown }) {
  if (!sessionChecked.value) await loadSession()
  if (to.meta.public) {
    return currentUser.value && to.name === 'login' ? { name: 'today' } : true
  }
  if (!currentUser.value) {
    return { name: 'login', query: to.fullPath && to.fullPath !== '/today' ? { redirect: to.fullPath } : {} }
  }
  if (to.meta.admin && !isAdmin.value) return { name: 'today' }
  return true
}

export const router = createRouter({
  history: createWebHistory(),
  routes
})

router.beforeEach(authGuard)
