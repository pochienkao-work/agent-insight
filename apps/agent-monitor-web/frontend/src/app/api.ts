// 後端 API 的 fetch 封裝：同源 cookie 工作階段、JSON、錯誤訊息整理、401 統一處理。

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message)
  }
}

type Query = Record<string, string | number | boolean | null | undefined>

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  query?: Query
  /** 登入請求自己處理 401（帳號或密碼錯誤），不觸發全域「登入已失效」處理 */
  skipUnauthorized?: boolean
}

let onUnauthorized: (() => void) | null = null

/** 註冊「工作階段失效」時的處理（清除登入狀態並導向登入頁） */
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn
}

export function buildQuery(query?: Query): string {
  if (!query) return ''
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue
    p.set(k, String(v))
  }
  const s = p.toString()
  return s ? `?${s}` : ''
}

/** FastAPI 的錯誤格式：detail 為字串（業務錯誤）或陣列（欄位驗證錯誤 422） */
export function detailMessage(status: number, body: unknown): string {
  const detail = (body as { detail?: unknown } | null)?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) return '輸入內容不正確，請檢查後再試'
  if (status === 401) return '請先登入'
  if (status === 403) return '沒有權限執行此操作'
  if (status === 404) return '找不到資料'
  return `伺服器發生錯誤（${status}）`
}

export async function api<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  const init: RequestInit = { method: opts.method ?? 'GET', credentials: 'same-origin', headers: {} }
  if (opts.body !== undefined) {
    ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
    init.body = JSON.stringify(opts.body)
  }
  let res: Response
  try {
    res = await fetch(`/api${path}${buildQuery(opts.query)}`, init)
  } catch {
    throw new ApiError('無法連線到伺服器，請確認網路或稍後再試', 0)
  }
  if (res.status === 204) return undefined as T
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    /* 沒有 JSON 內容 */
  }
  if (!res.ok) {
    if (res.status === 401 && !opts.skipUnauthorized) onUnauthorized?.()
    throw new ApiError(detailMessage(res.status, body), res.status)
  }
  return body as T
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e))
