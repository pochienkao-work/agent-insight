export class DbUnavailableError extends Error {
  constructor(
    public readonly attempts: number,
    public readonly lastError: Error
  ) {
    super(`資料庫無法連線（已嘗試 ${attempts} 次）：${lastError.message}`)
    this.name = 'DbUnavailableError'
  }
}

export interface RetryOptions {
  /** 首次失敗後的重試次數（spec：最多重試 3 次，所以總嘗試次數為 1 + 3） */
  retries?: number
  delayMs?: number
  sleep?: (ms: number) => Promise<void>
  /** 回傳 true 代表重試也沒用（例如資料庫版本不符），直接放棄不再重試 */
  isFatal?: (e: Error) => boolean
  /** 每次嘗試前呼叫，attempt 從 1 開始 */
  onAttempt?: (attempt: number, maxAttempts: number, lastError?: Error) => void
}

export const DEFAULT_RETRIES = 3
export const DEFAULT_RETRY_DELAY_MS = 2000

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const retries = opts.retries ?? DEFAULT_RETRIES
  const delayMs = opts.delayMs ?? DEFAULT_RETRY_DELAY_MS
  const sleep = opts.sleep ?? realSleep
  const maxAttempts = retries + 1

  let lastError: Error | undefined
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    opts.onAttempt?.(attempt, maxAttempts, lastError)
    try {
      return await fn()
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e))
      if (opts.isFatal?.(lastError)) throw new DbUnavailableError(attempt, lastError)
      if (attempt < maxAttempts) await sleep(delayMs)
    }
  }
  throw new DbUnavailableError(maxAttempts, lastError!)
}
