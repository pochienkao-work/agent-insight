import type { HeatCell, HourlyPoint, TokenCounts } from './shared/stats'
import { isSourceId, type SourceId } from './shared/sources'

const SOURCE_COLORS: Record<SourceId, string> = {
  'claude-code': 'var(--src-claude)',
  codex: 'var(--src-codex)',
  gemini: 'var(--src-gemini)',
  antigravity: 'var(--src-antigravity)',
  copilot: 'var(--src-copilot)'
}

/** 來源 Agent 的代表色（定義於 styles.css）；未知來源回傳 undefined，沿用圖表預設色 */
export function sourceColor(source: string | null | undefined): string | undefined {
  return isSourceId(source) ? SOURCE_COLORS[source] : undefined
}

export interface Segment {
  key: 'input' | 'output' | 'cacheCreation' | 'cacheRead'
  label: string
  value: number
  /** 占總量的比例（總量為 0 時為 0） */
  ratio: number
}

export const SEGMENT_LABELS: Record<Segment['key'], string> = {
  input: 'Input',
  output: 'Output',
  cacheCreation: 'Cache write',
  cacheRead: 'Cache read'
}

/** 把 token 四項拆成長條圖的區段，比例加總為 1（總量為 0 時全為 0） */
export function tokenSegments(c: TokenCounts): Segment[] {
  const total = c.input + c.output + c.cacheCreation + c.cacheRead
  const keys: Segment['key'][] = ['input', 'output', 'cacheCreation', 'cacheRead']
  return keys.map((key) => ({
    key,
    label: SEGMENT_LABELS[key],
    value: c[key],
    ratio: total === 0 ? 0 : c[key] / total
  }))
}

const pad = (n: number) => String(n).padStart(2, '0')

/** 本機時區的日期鍵 YYYY-MM-DD */
export function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 時段圖的數值：token 用量，或（沒有 token 的來源）AI 回應與提問的次數 */
export type HourMetric = 'tokens' | 'activity'

/** 範圍內沒有任何 token、但有活動時，改用次數畫圖 */
export function pickHourMetric(series: HourlyPoint[]): HourMetric {
  const noTokens = series.every((p) => p.tokens === 0)
  return noTokens && series.some((p) => p.messages + p.prompts > 0) ? 'activity' : 'tokens'
}

export interface HourBar {
  hour: number
  label: string
  value: number
  messages: number
  prompts: number
  /** 該小時尚未到來（今日曲線只畫到現在） */
  future: boolean
}

/**
 * 把「只含有資料整點」的序列補成指定日期的 24 小時；沒有資料的整點為 0。
 * 傳入 now 時，晚於現在的整點標記為 future。
 */
export function fillHours(series: HourlyPoint[], dayKey: string, now?: Date, metric: HourMetric = 'tokens'): HourBar[] {
  const byHour = new Map(series.map((p) => [p.hour, p]))
  const currentHour = now && localDayKey(now) === dayKey ? now.getHours() : now && localDayKey(now) < dayKey ? -1 : 23
  return Array.from({ length: 24 }, (_, h) => {
    const p = byHour.get(`${dayKey}T${pad(h)}:00`)
    return {
      hour: h,
      label: `${pad(h)}:00`,
      value: metric === 'activity' ? (p?.messages ?? 0) + (p?.prompts ?? 0) : (p?.tokens ?? 0),
      messages: p?.messages ?? 0,
      prompts: p?.prompts ?? 0,
      future: now ? h > currentHour : false
    }
  })
}

/** 把多日的序列依「一天中的小時」加總成 24 筆 */
export function hourOfDayProfile(cells: HeatCell[], metric: HourMetric = 'tokens'): HourBar[] {
  const out: HourBar[] = Array.from({ length: 24 }, (_, h) => ({
    hour: h, label: `${pad(h)}:00`, value: 0, messages: 0, prompts: 0, future: false
  }))
  for (const c of cells) {
    out[c.hour].value += metric === 'activity' ? c.messages : c.tokens
    out[c.hour].messages += c.messages
  }
  return out
}

export interface HeatGrid {
  /** rows[dow][hour] */
  rows: { value: number; messages: number }[][]
  max: number
}

/** 星期（0 = 日）× 小時 的 7 × 24 矩陣 */
export function heatGrid(cells: HeatCell[], metric: 'messages' | 'tokens'): HeatGrid {
  const rows = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ value: 0, messages: 0 })))
  let max = 0
  for (const c of cells) {
    const cell = rows[c.dow][c.hour]
    cell.messages = c.messages
    cell.value = metric === 'messages' ? c.messages : c.tokens
    max = Math.max(max, cell.value)
  }
  return { rows, max }
}

/** 0–1 的強度；max 為 0 時為 0。使用平方根壓縮，避免少數尖峰讓其他格子看不見 */
export function intensity(value: number, max: number): number {
  if (max <= 0 || value <= 0) return 0
  return Math.min(1, Math.sqrt(value / max))
}

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
