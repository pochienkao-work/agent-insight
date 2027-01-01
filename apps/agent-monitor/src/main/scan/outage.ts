import { isConnectionError } from '../db/service'
import type { ScanSummary } from './scanner'

/**
 * 掃描途中資料庫中斷時，各檔案的錯誤會被收進摘要而不是丟出。
 * 回傳第一個連線中斷的錯誤訊息（沒有則回傳 undefined）。處理進度因此沒有前進，恢復後下個週期會從原位置補收。
 */
export function connectionLossIn(summary: ScanSummary): string | undefined {
  return summary.errors.find((e) => isConnectionError({ message: e.message }))?.message
}
