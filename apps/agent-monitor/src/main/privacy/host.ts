/**
 * 連線主機是否為本機：localhost、127.0.0.1、::1 視為本機資料庫（不遮罩），其餘視為共用資料庫（寫入前遮罩）。
 * 未指定主機時，pg 會連本機，視為本機。
 */
export function isLocalHost(host: string | undefined | null): boolean {
  if (host === undefined || host === null) return true
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '')
  return h === '' || h === 'localhost' || h === '127.0.0.1' || h === '::1'
}

/** 共用資料庫（非本機）寫入前需要遮罩敏感資料 */
export function shouldMaskForHost(host: string | undefined | null): boolean {
  return !isLocalHost(host)
}
