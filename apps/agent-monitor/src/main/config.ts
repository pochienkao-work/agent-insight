import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface DbConfig {
  host: string
  port: number
  database: string
  /** 應用程式使用的專用低權限帳號 */
  user: string
  password: string
  /** 僅供建立資料表與帳號時使用（migration），執行期查詢不使用 */
  adminUser: string
  adminPassword: string
  /**
   * 啟動時是否由本程式套用資料庫 migration。
   * auto＝套用（需要管理帳號）；never＝只檢查版本，由管理者升級（共用資料庫的預設）。
   * 未設定時：本機資料庫為 auto、共用資料庫為 never。
   */
  migrate?: 'auto' | 'never'
}

/** 從本機資料庫切換到共用資料庫時，記下原本的本機連線（只含應用帳號），供「歷史遷移」讀取 */
export interface PreviousLocalDb {
  host: string
  port: number
  database: string
  user: string
  password: string
}

export interface ScanConfig {
  intervalMinutes: number
  /** 空字串代表使用 ~/.claude/projects */
  projectsDir: string
  /** 空字串代表使用 ~/.codex/sessions */
  codexDir: string
  /** 空字串代表使用 ~/.gemini/tmp */
  geminiDir: string
  /** 空字串代表使用 ~/.gemini（Antigravity 各應用目錄的上層） */
  antigravityDir: string
  /** 空字串代表使用 VS Code 的 %APPDATA%/Code/User/workspaceStorage */
  copilotDir: string
}

export interface AppConfig {
  database: DbConfig
  scan: ScanConfig
  previousLocal?: PreviousLocalDb
}

export interface LoadedConfig {
  config: AppConfig
  source: 'file' | 'default'
  path: string
  warnings: string[]
}

// 以下密碼為開發用假值，與 docker-compose.yml 對應；實際使用請在設定檔中修改。
export const DEFAULT_CONFIG: AppConfig = {
  database: {
    host: '127.0.0.1',
    port: 5433,
    database: 'agent_monitor',
    user: 'cm_app',
    password: 'dev-app-change-me',
    adminUser: 'cm_admin',
    adminPassword: 'dev-admin-change-me'
  },
  scan: { intervalMinutes: 10, projectsDir: '', codexDir: '', geminiDir: '', antigravityDir: '', copilotDir: '' }
}

export const MIN_INTERVAL_MINUTES = 1
export const MAX_INTERVAL_MINUTES = 1440

export function resolveConfigPath(appDataDir: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.AGENT_MONITOR_CONFIG || join(appDataDir, 'AgentMonitor', 'config.json')
}

export function defaultCopilotDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Code', 'User', 'workspaceStorage')
}

export function defaultProjectsDir(): string {
  return join(homedir(), '.claude', 'projects')
}

export function loadConfig(path: string): LoadedConfig {
  const warnings: string[] = []
  const base = structuredClone(DEFAULT_CONFIG)

  if (!existsSync(path)) {
    warnings.push(`找不到設定檔 ${path}，使用預設值（開發用資料庫帳密）。`)
    return { config: finalize(base), source: 'default', path, warnings }
  }

  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf-8'))
  } catch (e) {
    warnings.push(`設定檔無法解析（${(e as Error).message}），使用預設值。`)
    return { config: finalize(base), source: 'default', path, warnings }
  }

  const obj = (raw ?? {}) as Record<string, any>
  const db = (obj.database ?? {}) as Record<string, unknown>
  for (const key of Object.keys(base.database) as (keyof DbConfig)[]) {
    const v = db[key]
    if (v === undefined) continue
    if (typeof v === typeof base.database[key]) (base.database as any)[key] = v
    else warnings.push(`設定值 database.${key} 型別不正確，改用預設值。`)
  }

  if (db.migrate === 'auto' || db.migrate === 'never') base.database.migrate = db.migrate
  else if (db.migrate !== undefined) warnings.push('設定值 database.migrate 只能是 auto 或 never，改用預設行為。')

  const prev = obj.previousLocal as Record<string, unknown> | undefined
  if (prev && typeof prev === 'object' && typeof prev.host === 'string' && typeof prev.port === 'number' &&
      typeof prev.database === 'string' && typeof prev.user === 'string' && typeof prev.password === 'string') {
    base.previousLocal = { host: prev.host, port: prev.port, database: prev.database, user: prev.user, password: prev.password }
  }

  const scan = (obj.scan ?? {}) as Record<string, unknown>
  if (scan.intervalMinutes !== undefined) {
    const n = scan.intervalMinutes
    if (typeof n === 'number' && Number.isFinite(n) && n >= MIN_INTERVAL_MINUTES && n <= MAX_INTERVAL_MINUTES) {
      base.scan.intervalMinutes = n
    } else {
      warnings.push(`scan.intervalMinutes 必須介於 ${MIN_INTERVAL_MINUTES} 與 ${MAX_INTERVAL_MINUTES}，改用預設值。`)
    }
  }
  if (typeof scan.projectsDir === 'string') base.scan.projectsDir = scan.projectsDir
  if (typeof scan.codexDir === 'string') base.scan.codexDir = scan.codexDir
  if (typeof scan.geminiDir === 'string') base.scan.geminiDir = scan.geminiDir
  if (typeof scan.antigravityDir === 'string') base.scan.antigravityDir = scan.antigravityDir
  if (typeof scan.copilotDir === 'string') base.scan.copilotDir = scan.copilotDir

  return { config: finalize(base), source: 'file', path, warnings }
}

/**
 * 設定檔已由設定頁寫入後，更新啟動時載入的狀態：
 * 設定檔現在存在，「找不到設定檔」與資料庫欄位值不正確的警告已過期（database 區段已整份重寫）。
 */
export function markConfigFileSaved(loaded: LoadedConfig): void {
  loaded.source = 'file'
  loaded.warnings = loaded.warnings.filter((w) => !w.startsWith('找不到設定檔') && !w.startsWith('設定值 database.'))
}

function finalize(c: AppConfig): AppConfig {
  if (!c.scan.projectsDir) c.scan.projectsDir = defaultProjectsDir()
  if (!c.scan.codexDir) c.scan.codexDir = join(homedir(), '.codex', 'sessions')
  if (!c.scan.geminiDir) c.scan.geminiDir = join(homedir(), '.gemini', 'tmp')
  if (!c.scan.antigravityDir) c.scan.antigravityDir = join(homedir(), '.gemini')
  if (!c.scan.copilotDir) c.scan.copilotDir = defaultCopilotDir()
  return c
}
