import { getIdentity, type Identity } from '../identity'

/**
 * 查詢範圍（FR-10）：永遠限定在「這台電腦＋這個使用者」的資料；source 可再限定單一來源 Agent。
 * 即使連到共用資料庫，也不會看到其他使用者或其他電腦的資料。
 */
export interface QueryScope {
  /** 來源 Agent；省略或 'all' 代表全部來源 */
  source?: string
  /** 預設為目前登入者；僅供測試覆寫 */
  identity?: Identity
}

export const ALL_SOURCES = 'all'

export interface ResolvedScope {
  hostname: string
  osUser: string
  source: string | null
}

export function resolveScope(scope?: QueryScope): ResolvedScope {
  const id = scope?.identity ?? getIdentity()
  const source = scope?.source && scope.source !== ALL_SOURCES ? scope.source : null
  return { hostname: id.hostname, osUser: id.osUser, source }
}

/**
 * 產生 session 別名上的範圍條件，並回傳要附加到參數陣列的值。
 * @param alias session 資料表的別名
 * @param firstParam 第一個範圍參數的編號（$n）
 */
export function scopeSql(alias: string, firstParam: number, scope?: QueryScope): { sql: string; params: unknown[] } {
  const r = resolveScope(scope)
  const a = firstParam
  return {
    sql: `${alias}.hostname = $${a} AND ${alias}.os_user = $${a + 1} AND ($${a + 2}::text IS NULL OR ${alias}.source = $${a + 2}::text)`,
    params: [r.hostname, r.osUser, r.source]
  }
}

/** 來源代碼的顯示順序 */
export const SOURCE_ORDER = ['claude-code', 'codex', 'gemini', 'antigravity', 'copilot']
export const sourceRank = (s: string): number => {
  const i = SOURCE_ORDER.indexOf(s)
  return i < 0 ? SOURCE_ORDER.length : i
}
