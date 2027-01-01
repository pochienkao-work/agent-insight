import type pg from 'pg'
import { MAX_INTERVAL_MINUTES, MIN_INTERVAL_MINUTES } from './config'
import { ValidationError } from './prices'
import { getSetting, setSetting, SETTING_KEYS } from './settings'

export function validateInterval(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < MIN_INTERVAL_MINUTES || v > MAX_INTERVAL_MINUTES) {
    throw new ValidationError(`掃描間隔必須是 ${MIN_INTERVAL_MINUTES} 到 ${MAX_INTERVAL_MINUTES} 之間的整數（分鐘）`)
  }
  return v
}

/** 使用者在設定畫面設定的間隔優先於設定檔 */
export async function getEffectiveInterval(
  db: pg.Pool | pg.PoolClient,
  configDefault: number
): Promise<{ minutes: number; source: 'user' | 'config' }> {
  const v = await getSetting<number>(db, SETTING_KEYS.intervalMinutes)
  if (typeof v === 'number' && v >= MIN_INTERVAL_MINUTES && v <= MAX_INTERVAL_MINUTES) return { minutes: v, source: 'user' }
  return { minutes: configDefault, source: 'config' }
}

export async function setScanInterval(db: pg.Pool | pg.PoolClient, minutes: unknown): Promise<number> {
  const v = validateInterval(minutes)
  await setSetting(db, SETTING_KEYS.intervalMinutes, v)
  return v
}
