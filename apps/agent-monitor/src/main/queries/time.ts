import type { RangeKey } from '../../shared/stats'

export interface TimeRange {
  from: Date
  to: Date
}

/** 本機時區當日 0 點 */
export function startOfLocalDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0)
}

export function localTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

/**
 * 將範圍代碼轉為時間區間 [from, to)。「今日」為本機時區 0 點至現在。
 * 7d / 30d 含今日在內，以本機時區 0 點為起點。
 */
export function resolveRange(key: RangeKey, now: Date = new Date()): TimeRange {
  const today = startOfLocalDay(now)
  // 上界取到下一毫秒，讓「現在」這一刻的資料也包含在內
  const to = new Date(now.getTime() + 1)
  switch (key) {
    case 'today':
      return { from: today, to }
    case '7d':
      return { from: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6), to }
    case '30d':
      return { from: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29), to }
    case 'all':
      return { from: new Date(0), to }
  }
}

export const RANGE_KEYS: readonly RangeKey[] = ['today', '7d', '30d', 'all']
export const isRangeKey = (v: unknown): v is RangeKey => RANGE_KEYS.includes(v as RangeKey)
