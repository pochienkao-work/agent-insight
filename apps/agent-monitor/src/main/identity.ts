import { hostname, userInfo } from 'node:os'

/** 這台電腦與目前登入者；共用資料庫以此區隔各人的資料 */
export interface Identity {
  /** Windows 使用者帳號 */
  osUser: string
  /** 電腦名稱 */
  hostname: string
}

let override: Identity | null = null

export function getIdentity(): Identity {
  if (override) return override
  let osUser = ''
  try {
    osUser = userInfo().username
  } catch {
    // 少數環境（無使用者資料庫）會丟錯，改用環境變數
  }
  osUser = osUser || process.env.USERNAME || process.env.USER || 'unknown'
  return { osUser, hostname: hostname() || process.env.COMPUTERNAME || 'unknown' }
}

/** 僅供測試：覆寫身分；傳入 null 還原 */
export function setIdentityForTest(id: Identity | null): void {
  override = id
}

/** app_setting 的個人範圍字串（每位使用者在每台電腦各一份） */
export function personalScope(id: Identity = getIdentity()): string {
  return `${id.hostname}/${id.osUser}`
}
