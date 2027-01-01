import type { IpcResult } from './shared/types'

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
  return (e as Error)?.message ?? String(e)
}
