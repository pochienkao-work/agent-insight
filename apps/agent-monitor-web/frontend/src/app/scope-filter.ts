// 管理者的查詢範圍篩選：預設看全部；可縮小到某位 Web 使用者或某台電腦。
// 一般使用者的範圍由後端依其對應決定，前端不送這些參數（送了後端也會 403）。
import { computed, reactive } from 'vue'
import { isAdmin } from './session'

export const adminScope = reactive({ user: '', hostname: '' })

/** 範圍改變時畫面要重新載入：給 watch 使用 */
export const scopeKey = computed(() => (isAdmin.value ? `${adminScope.user}|${adminScope.hostname}` : ''))

export function scopeParams(): { user?: number; hostname?: string } {
  if (!isAdmin.value) return {}
  return {
    user: adminScope.user ? Number(adminScope.user) : undefined,
    hostname: adminScope.hostname || undefined
  }
}

export function resetScope(): void {
  adminScope.user = ''
  adminScope.hostname = ''
}
