// 登入狀態：目前使用者、是否已檢查過工作階段、登入／登出／改密碼。
import { computed, ref } from 'vue'
import { api } from './api'
import type { AuthUser } from '../shared/web'

export const currentUser = ref<AuthUser | null>(null)
export const sessionChecked = ref(false)
export const isAdmin = computed(() => currentUser.value?.role === 'admin')

/** 向後端確認目前的登入狀態（頁面重新整理後用 cookie 還原） */
export async function loadSession(): Promise<AuthUser | null> {
  try {
    currentUser.value = await api<AuthUser>('/auth/me', { skipUnauthorized: true })
  } catch {
    // 未登入（401）或後端暫時無法連線：都視為沒有登入狀態
    currentUser.value = null
  } finally {
    sessionChecked.value = true
  }
  return currentUser.value
}

export async function login(account: string, password: string): Promise<AuthUser> {
  const user = await api<AuthUser>('/auth/login', { method: 'POST', body: { account, password }, skipUnauthorized: true })
  currentUser.value = user
  sessionChecked.value = true
  return user
}

export async function logout(): Promise<void> {
  try {
    await api('/auth/logout', { method: 'POST', skipUnauthorized: true })
  } finally {
    currentUser.value = null
  }
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await api('/auth/password', { method: 'POST', body: { currentPassword, newPassword } })
  // 預設密碼提示在改密碼後即不再成立；重新取得最新狀態
  await loadSession()
}

/** 工作階段失效（被其他裝置改密碼、被停用等）：清除本機狀態 */
export function clearSession(): void {
  currentUser.value = null
}
