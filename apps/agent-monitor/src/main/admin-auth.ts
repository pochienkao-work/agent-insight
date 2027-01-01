import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type pg from 'pg'
import { ValidationError } from './prices'
import { GLOBAL_SCOPE, getSetting, setSetting, SETTING_KEYS } from './settings'

type Db = pg.Pool | pg.PoolClient

/** 尚未變更過密碼時使用的預設管理者密碼；首次使用後請至「設定」變更 */
export const DEFAULT_ADMIN_PASSWORD = '#6225'
export const MIN_PASSWORD_LENGTH = 4
export const MAX_PASSWORD_LENGTH = 128

const MAX_FAILURES = 5
const LOCK_MS = 30_000

const SCRYPT_KEYLEN = 32

/** 格式：scrypt$<salt hex>$<hash hex> */
export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN)
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`
}

export function verifyHash(password: string, stored: unknown): boolean {
  if (typeof stored !== 'string') return false
  const [kind, saltHex, hashHex] = stored.split('$')
  if (kind !== 'scrypt' || !saltHex || !hashHex) return false
  const expected = Buffer.from(hashHex, 'hex')
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

// ---- 失敗節流（記憶體內，重啟即重置） ----
let failures = 0
let lockedUntil = 0

/** 僅供測試：重置節流狀態 */
export function resetAdminThrottleForTest(): void {
  failures = 0
  lockedUntil = 0
}

/** 密碼錯誤次數過多而暫時鎖定 */
export class AdminLockedError extends Error {
  constructor(public readonly seconds: number) {
    super(`密碼錯誤次數過多，請於 ${seconds} 秒後再試`)
    this.name = 'AdminLockedError'
  }
}

function assertNotLocked(now: number): void {
  if (now < lockedUntil) throw new AdminLockedError(Math.ceil((lockedUntil - now) / 1000))
}

function recordResult(ok: boolean, now: number): void {
  if (ok) {
    failures = 0
    return
  }
  failures += 1
  if (failures >= MAX_FAILURES) {
    failures = 0
    lockedUntil = now + LOCK_MS
  }
}

async function storedHash(db: Db | null): Promise<unknown> {
  if (!db) return undefined // 資料庫未就緒：只能以預設密碼驗證
  return getSetting(db, SETTING_KEYS.adminPasswordHash, GLOBAL_SCOPE)
}

function matches(input: string, stored: unknown): boolean {
  if (stored === undefined || stored === null) return input === DEFAULT_ADMIN_PASSWORD
  return verifyHash(input, stored)
}

/**
 * 驗證管理者密碼。db 為 null（資料庫未就緒）時只接受預設密碼。
 * 連續失敗過多會暫時鎖定，鎖定期間拋出錯誤（訊息含剩餘秒數）。
 */
export async function verifyAdminPassword(db: Db | null, input: unknown, now: number = Date.now()): Promise<boolean> {
  assertNotLocked(now)
  const pw = typeof input === 'string' ? input.slice(0, MAX_PASSWORD_LENGTH) : ''
  const ok = pw !== '' && matches(pw, await storedHash(db))
  recordResult(ok, now)
  return ok
}

export function validateNewPassword(next: unknown, current: string): string {
  if (typeof next !== 'string' || next.length < MIN_PASSWORD_LENGTH || next.length > MAX_PASSWORD_LENGTH) {
    throw new ValidationError(`新密碼長度必須在 ${MIN_PASSWORD_LENGTH} 到 ${MAX_PASSWORD_LENGTH} 個字元之間`)
  }
  if (next === current) throw new ValidationError('新密碼不可與目前密碼相同')
  return next
}

/** 變更管理者密碼：需先通過目前密碼驗證；只儲存雜湊 */
export async function changeAdminPassword(db: Db, current: unknown, next: unknown, now: number = Date.now()): Promise<void> {
  assertNotLocked(now)
  const cur = typeof current === 'string' ? current.slice(0, MAX_PASSWORD_LENGTH) : ''
  const ok = cur !== '' && matches(cur, await storedHash(db))
  recordResult(ok, now)
  if (!ok) throw new ValidationError('目前密碼不正確')
  const pw = validateNewPassword(next, cur)
  await setSetting(db, SETTING_KEYS.adminPasswordHash, hashPassword(pw), GLOBAL_SCOPE)
}
