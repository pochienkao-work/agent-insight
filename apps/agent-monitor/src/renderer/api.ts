import type { IpcResult } from '../shared/types'

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code: string
  ) {
    super(message)
  }
}

/** 取出 IPC 結果；失敗時丟出帶有錯誤代碼的 ApiError */
export function unwrap<T>(r: IpcResult<T>): T {
  if (r.ok) return r.data
  throw new ApiError(r.error.message, r.error.code)
}

/** 把任何錯誤轉成使用者看得懂的訊息 */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError && e.code === 'DB_NOT_READY') return '資料庫尚未就緒，請稍後再試或先處理畫面上方的連線提示。'
  return (e as Error)?.message ?? String(e)
}
