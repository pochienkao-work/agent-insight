import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import pg from 'pg'
import type { ConnectionInput, ConnectionTestResult, ConnectionView } from '../shared/settings'
import type { AppConfig, DbConfig } from './config'
import { checkSchema, effectiveMigrateMode } from './db/service'
import { isLocalHost } from './privacy/host'
import { ValidationError } from './prices'

const SAFE_NAME = /^[A-Za-z0-9_.-]+$/

/** 驗證設定頁送來的連線設定；回傳整理後的值（密碼省略時為 undefined＝沿用目前密碼） */
export function validateConnectionInput(raw: unknown): ConnectionInput {
  const r = (raw ?? {}) as Record<string, unknown>
  const host = typeof r.host === 'string' ? r.host.trim() : ''
  if (!host || host.length > 253 || /[\s\u0000-\u001f/\\@]/.test(host)) throw new ValidationError('請輸入有效的主機名稱或 IP')
  const port = r.port
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new ValidationError('連接埠必須是 1 到 65535 的整數')
  const database = typeof r.database === 'string' ? r.database.trim() : ''
  if (!database || database.length > 63 || !SAFE_NAME.test(database)) throw new ValidationError('資料庫名稱只能包含英數字、底線、連字號與句點（最長 63 字）')
  const user = typeof r.user === 'string' ? r.user.trim() : ''
  if (!user || user.length > 63 || !SAFE_NAME.test(user)) throw new ValidationError('帳號只能包含英數字、底線、連字號與句點（最長 63 字）')
  let password: string | undefined
  if (r.password !== undefined && r.password !== null && r.password !== '') {
    if (typeof r.password !== 'string' || r.password.length > 200) throw new ValidationError('密碼過長')
    password = r.password
  }
  let migrate: 'auto' | 'never' | undefined
  if (r.migrate !== undefined && r.migrate !== null) {
    if (r.migrate !== 'auto' && r.migrate !== 'never') throw new ValidationError('migration 模式只能是 auto 或 never')
    migrate = r.migrate
  }
  return { host, port, database, user, password, migrate }
}

/** 套用連線設定到目前設定：沿用管理帳號與未輸入的密碼 */
export function applyConnectionInput(current: DbConfig, input: ConnectionInput): DbConfig {
  const next: DbConfig = {
    ...current,
    host: input.host,
    port: input.port,
    database: input.database,
    user: input.user,
    password: input.password ?? current.password
  }
  if (input.migrate) next.migrate = input.migrate
  else delete next.migrate
  return next
}

export function toConnectionView(config: AppConfig, configPath: string): ConnectionView {
  const db = config.database
  const shared = !isLocalHost(db.host)
  const prev = config.previousLocal
  return {
    host: db.host,
    port: db.port,
    database: db.database,
    user: db.user,
    hasPassword: db.password.length > 0,
    migrate: effectiveMigrateMode(db),
    migrateExplicit: db.migrate !== undefined,
    mode: shared ? 'shared' : 'local',
    maskingActive: shared,
    configPath,
    previousLocal: prev ? { host: prev.host, port: prev.port, database: prev.database } : null
  }
}

/**
 * 測試連線：以輸入的應用帳號連線並檢查資料庫版本，不寫入任何資料、不儲存設定。
 * 錯誤訊息只回報原因，不包含密碼。
 */
export async function testConnection(current: DbConfig, input: ConnectionInput): Promise<ConnectionTestResult> {
  const cfg = applyConnectionInput(current, input)
  const mode = isLocalHost(cfg.host) ? 'local' : 'shared'
  const pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database, max: 1, connectionTimeoutMillis: 5000 })
  try {
    const c = await pool.connect()
    try {
      const check = await checkSchema(c)
      const empty = check.missing.length > 0 && check.unknown.length === 0 && (await tableMissing(c))
      // 儲存後由本程式套用 migration 時，需要管理帳號可用；先驗證，避免測試通過、儲存後才失敗
      const needsAdmin = (empty || check.status === 'older') && effectiveMigrateMode(cfg) === 'auto'
      if (needsAdmin) {
        const adminError = await checkAdmin(cfg)
        if (adminError) return { ok: false, mode, message: adminError }
      }
      if (empty) {
        return {
          ok: true,
          mode,
          schema: 'empty',
          message: needsAdmin ? '已連線；資料庫尚未初始化，儲存後會自動建立資料表。' : '已連線，但資料庫尚未初始化，請由管理者先建立資料表。'
        }
      }
      if (check.status === 'older') return { ok: true, mode, schema: 'older', message: `已連線，但資料庫版本較舊（缺少 ${check.missing.join('、')}）；${needsAdmin ? '儲存後會自動升級' : '需要管理者升級'}。` }
      if (check.status === 'newer') return { ok: true, mode, schema: 'newer', message: '已連線，但資料庫版本比本程式新，只能讀取。請更新 AgentMonitor。' }
      return { ok: true, mode, schema: 'ok', message: '連線成功，資料庫版本一致。' }
    } finally {
      c.release()
    }
  } catch (e) {
    return { ok: false, mode, message: `無法連線：${describeConnectError(e)}` }
  } finally {
    await pool.end().catch(() => {})
  }
}

/** 驗證設定檔中的管理帳號可登入；成功回傳 null，失敗回傳說明（不含密碼） */
async function checkAdmin(cfg: DbConfig): Promise<string | null> {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: 'postgres', connectionTimeoutMillis: 5000 })
  try {
    await c.connect()
    return null
  } catch (e) {
    return `此資料庫需要由本程式建立或升級資料表，但管理帳號 ${cfg.adminUser} 無法登入：${describeConnectError(e)}。請在設定檔修改 adminUser／adminPassword，或將「migration 模式」改為由管理者升級。`
  } finally {
    await c.end().catch(() => {})
  }
}

async function tableMissing(c: pg.PoolClient): Promise<boolean> {
  const r = await c.query(`SELECT to_regclass('public.schema_migrations') AS t`)
  return r.rows[0].t === null
}

/** 把 pg 錯誤轉成不含機敏內容的簡短說明 */
export function describeConnectError(e: unknown): string {
  const err = e as { code?: string; message?: string }
  switch (err.code) {
    case 'ECONNREFUSED': return '主機拒絕連線（確認主機、連接埠與資料庫是否已啟動）'
    case 'ENOTFOUND': return '找不到主機（確認主機名稱）'
    case 'ETIMEDOUT': return '連線逾時（確認網路與防火牆）'
    case '28P01': return '帳號或密碼錯誤'
    case '28000': return '帳號沒有連線權限'
    case '3D000': return '資料庫不存在'
  }
  return (err.message ?? String(e)).replace(/password[^\s]*/gi, '***').slice(0, 200)
}

/**
 * 把連線設定寫回設定檔（只更新 database 與 previousLocal，其他內容原樣保留）。
 * 先寫暫存檔再改名，避免寫到一半損壞設定檔。
 * 注意：設定檔含明文密碼，請限制檔案存取權限。
 */
export function saveConnectionToFile(path: string, db: DbConfig, previousLocal?: AppConfig['previousLocal'] | null): void {
  let obj: Record<string, any> = {}
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf-8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed
    } catch {
      throw new Error('設定檔目前無法解析，為避免覆蓋內容，未儲存。請先修正或刪除設定檔。')
    }
  }
  const out: Record<string, unknown> = {
    host: db.host, port: db.port, database: db.database, user: db.user, password: db.password,
    adminUser: db.adminUser, adminPassword: db.adminPassword
  }
  if (db.migrate) out.migrate = db.migrate
  obj.database = out
  if (previousLocal === null) delete obj.previousLocal
  else if (previousLocal) obj.previousLocal = previousLocal
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 })
  renameSync(tmp, path)
}

/**
 * 決定儲存連線設定時要記住的「原本的本機連線」：
 * 從本機切到共用庫時記下舊的本機設定；切回本機或本來就是共用庫則沿用／清除。
 */
export function nextPreviousLocal(current: AppConfig, next: DbConfig): AppConfig['previousLocal'] | null | undefined {
  const wasLocal = isLocalHost(current.database.host)
  const willBeLocal = isLocalHost(next.host)
  if (wasLocal && !willBeLocal) {
    const d = current.database
    return { host: d.host, port: d.port, database: d.database, user: d.user, password: d.password }
  }
  if (willBeLocal) return null // 回到本機：不再需要遷移來源
  return current.previousLocal // 共用庫改共用庫：沿用
}
