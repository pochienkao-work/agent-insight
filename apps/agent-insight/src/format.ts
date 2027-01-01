import { isSourceId, SOURCE_LABELS } from './shared/sources'

const nf = new Intl.NumberFormat('en-US')

export const fmtInt = (n: number): string => nf.format(Math.round(n))

/** 大數字縮寫：1.2K、3.4M、5.6B */
export function fmtCompact(n: number): string {
  const abs = Math.abs(n)
  if (abs >= 1e9) return (n / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B'
  if (abs >= 1e6) return (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M'
  if (abs >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K'
  return String(Math.round(n))
}

export const fmtUsd = (n: number): string =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 })

export const fmtPercent = (ratio: number): string => (ratio * 100).toFixed(ratio > 0 && ratio < 0.1 ? 1 : 0) + '%'

export function fmtDateTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 專案顯示名稱：優先用工作目錄的最後一段，否則用資料夾名稱 */
export function projectName(p: { displayPath: string | null; folderKey: string }): string {
  if (p.displayPath) {
    const parts = p.displayPath.split(/[\\/]+/).filter(Boolean)
    if (parts.length) return parts[parts.length - 1]
  }
  return p.folderKey
}


/** 來源 Agent 的顯示名稱；未知代碼原樣顯示 */
export const sourceLabel = (source: string): string => (isSourceId(source) ? SOURCE_LABELS[source] : source)

export interface CostLike {
  costUsd: number
  costAvailable?: boolean
  costIncomplete?: boolean
  estimatedCostUsd?: number
  estimatedMessages?: number
}

/**
 * 費用顯示：完全無法計價（沒有 token 資料或全部缺單價）顯示「—」，不顯示 $0；
 * 只有部分可計價時註明「不完整」。舊資料沒有旗標時視為可計價。
 */
export function fmtCost(c: CostLike): string {
  const measured = c.costAvailable === false ? '—' : fmtUsd(c.costUsd) + (c.costIncomplete ? ' (incomplete)' : '')
  return measured + fmtEstimatedCost(c)
}

/** 以模型單價對應推算的金額另外列出，永遠不併入上面的金額 */
export const fmtEstimatedCost = (c: CostLike): string =>
  c.estimatedMessages ? `  + est. ${fmtUsd(c.estimatedCostUsd ?? 0)} (mapped price, not included)` : ''
