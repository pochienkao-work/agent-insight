import pg from 'pg'
import type { DbConfig } from '../config'
import type { DbState } from '../../shared/types'
import { isLocalHost } from '../privacy/host'
import { listMigrations, migrate as realMigrate } from './migrate'
import { withRetry, type RetryOptions } from './retry'

export function createPool(cfg: DbConfig): pg.Pool {
  return new pg.Pool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    max: 5,
    connectionTimeoutMillis: 5000
  })
}

async function ping(pool: pg.Pool): Promise<void> {
  const c = await pool.connect()
  try {
    await c.query('SELECT 1')
  } finally {
    c.release()
  }
}

/** 本程式是否負責套用 migration：未指定時，本機資料庫自動套用、共用資料庫由管理者升級 */
export function effectiveMigrateMode(cfg: Pick<DbConfig, 'host' | 'migrate'>): 'auto' | 'never' {
  return cfg.migrate ?? (isLocalHost(cfg.host) ? 'auto' : 'never')
}

export type SchemaStatus = 'ok' | 'older' | 'newer'

export interface SchemaCheck {
  status: SchemaStatus
  /** 資料庫缺少的 migration（status = older 時） */
  missing: string[]
  /** 資料庫有、本程式不認得的 migration（status = newer 時） */
  unknown: string[]
}

/** 比對資料庫已套用的 migration 與本程式內建的版本（只需要讀取權限） */
export async function checkSchema(db: pg.Pool | pg.PoolClient, expected: string[] = listMigrations().map((m) => m.version)): Promise<SchemaCheck> {
  let applied: string[] = []
  try {
    applied = (await db.query('SELECT version FROM schema_migrations')).rows.map((r) => r.version as string)
  } catch (e: any) {
    if (e?.code !== '42P01') throw e // 42P01：資料表不存在＝尚未初始化，視為缺少全部
  }
  const have = new Set(applied)
  const want = new Set(expected)
  const missing = expected.filter((v) => !have.has(v))
  const unknown = applied.filter((v) => !want.has(v))
  // 缺少的優先：本程式的寫入依賴這些結構，不能用
  return { status: missing.length > 0 ? 'older' : unknown.length > 0 ? 'newer' : 'ok', missing, unknown }
}

/** 資料庫版本比本程式舊：重試也沒用，需要管理者升級資料庫 */
export class SchemaTooOldError extends Error {
  constructor(public readonly missing: string[]) {
    super(`資料庫版本較舊（缺少 ${missing.join('、')}），請由管理者升級資料庫後再連線。`)
    this.name = 'SchemaTooOldError'
  }
}

const CONNECTION_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EPIPE', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])

/** 判斷錯誤是否為「資料庫連不上或連線中斷」（而不是 SQL 錯誤） */
export function isConnectionError(e: unknown): boolean {
  const err = e as { code?: string; message?: string } | undefined
  if (!err) return false
  if (err.code && (CONNECTION_CODES.has(err.code) || err.code.startsWith('08') || err.code.startsWith('57P'))) return true
  return /Connection terminated|connection timeout|timeout exceeded when trying to connect|ECONNREFUSED|ECONNRESET|server closed the connection/i.test(err.message ?? '')
}

/** 管理帳號登入失敗時，補上「是管理帳號、該怎麼處理」的說明；其他錯誤維持原樣 */
export function describeAdminFailure(e: unknown, cfg: Pick<DbConfig, 'adminUser'>): Error | null {
  const code = (e as { code?: string } | undefined)?.code
  if (code !== '28P01' && code !== '28000') return null
  return new Error(
    `管理帳號 ${cfg.adminUser} 無法登入（${code === '28P01' ? '帳號或密碼錯誤' : '沒有連線權限'}）。` +
      '請在設定檔修改 adminUser／adminPassword，或將「migration 模式」改為由管理者升級。'
  )
}

export interface DatabaseDeps {
  migrate: (cfg: DbConfig) => Promise<unknown>
  createPool: (cfg: DbConfig) => pg.Pool
  /** 驗證資料庫版本；測試可注入 */
  checkSchema?: (pool: pg.Pool) => Promise<SchemaCheck>
}

/**
 * 管理資料庫連線與狀態：啟動時（本機資料庫）先套用 migration，再建立連線池；
 * 共用資料庫預設不套用 migration，只檢查版本。
 * 連不上時依 spec 重試（首次失敗後最多 3 次），仍失敗則進入 unavailable，
 * 由使用者手動重試，或在下一個掃描週期再自動嘗試。
 */
export class DatabaseService {
  private pool: pg.Pool | null = null
  private starting: Promise<void> | null = null
  private listeners = new Set<(s: DbState) => void>()
  state: DbState = { status: 'idle', attempt: 0, maxAttempts: 0 }

  constructor(
    private cfg: DbConfig,
    private readonly retryOptions: RetryOptions = {},
    private readonly deps: DatabaseDeps = { migrate: realMigrate, createPool }
  ) {}

  /** 目前使用的連線設定（密碼請勿輸出到日誌或畫面） */
  get config(): DbConfig {
    return this.cfg
  }

  /** 目前是否連到共用資料庫 */
  get isShared(): boolean {
    return !isLocalHost(this.cfg.host)
  }

  onChange(fn: (s: DbState) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private setState(s: DbState): void {
    this.state = { ...s, shared: this.isShared }
    this.listeners.forEach((fn) => fn(this.state))
  }

  isReady(): boolean {
    return this.state.status === 'ready' && this.pool !== null
  }

  /** 可以寫入新資料：資料庫就緒，且版本不比本程式新 */
  canWrite(): boolean {
    return this.isReady() && !this.state.readOnly
  }

  getPool(): pg.Pool {
    if (!this.pool || this.state.status !== 'ready') throw new Error('資料庫尚未就緒')
    return this.pool
  }

  /** 啟動或手動重試。已在連線中時回傳同一個進行中的工作。 */
  start(): Promise<void> {
    if (this.isReady()) return Promise.resolve()
    if (this.starting) return this.starting
    this.starting = this.run().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  /** 以新的連線設定重新連線（設定頁儲存後呼叫）。舊的連線池會先關閉。 */
  async reconfigure(cfg: DbConfig): Promise<void> {
    await this.starting?.catch(() => {})
    await this.stop()
    this.cfg = cfg
    await this.start()
  }

  /**
   * 掃描或查詢時發現連線中斷：關閉連線池並進入 unavailable，
   * 下一個掃描週期（或使用者按「重新連線」）會自動重新連線。
   */
  async markUnavailable(reason: Error | string, failedPool?: pg.Pool | null): Promise<void> {
    // 失敗的是舊的連線池（例如掃描進行中使用者剛重新設定連線）時，不要把新的連線池也關掉
    if (failedPool !== undefined && failedPool !== this.pool) return
    if (this.state.status === 'unavailable' && !this.pool) return
    const p = this.pool
    this.pool = null
    this.setState({
      status: 'unavailable',
      attempt: this.state.attempt,
      maxAttempts: this.state.maxAttempts,
      message: typeof reason === 'string' ? reason : reason.message
    })
    await p?.end().catch(() => {})
  }

  private async run(): Promise<void> {
    try {
      let schema: SchemaCheck = { status: 'ok', missing: [], unknown: [] }
      const mode = effectiveMigrateMode(this.cfg)
      await withRetry(
        async () => {
          // auto：資料庫已是最新（或比本程式新）時，只用應用帳號連線，不需要也不使用管理帳號
          const ready = mode === 'auto' ? await this.probeReady() : null
          if (ready) {
            schema = ready.schema
            this.pool = ready.pool
            return
          }
          if (mode === 'auto') {
            try {
              await this.deps.migrate(this.cfg)
            } catch (e) {
              throw describeAdminFailure(e, this.cfg) ?? e
            }
          }
          const pool = this.deps.createPool(this.cfg)
          try {
            await ping(pool)
            if (mode === 'never') {
              schema = await this.check(pool)
              if (schema.status === 'older') throw new SchemaTooOldError(schema.missing)
            }
          } catch (e) {
            await pool.end().catch(() => {})
            throw e
          }
          this.pool = pool
        },
        {
          ...this.retryOptions,
          isFatal: (e) => e instanceof SchemaTooOldError,
          onAttempt: (attempt, maxAttempts, lastError) => {
            this.setState({ status: 'connecting', attempt, maxAttempts, message: lastError?.message })
            this.retryOptions.onAttempt?.(attempt, maxAttempts, lastError)
          }
        }
      )
      const newer = schema.status === 'newer'
      this.setState({
        status: 'ready',
        attempt: this.state.attempt,
        maxAttempts: this.state.maxAttempts,
        schema: schema.status,
        readOnly: newer,
        message: newer ? `資料庫版本比本程式新（${schema.unknown.join('、')}），為避免寫入錯誤，目前只能讀取。請更新 AgentMonitor。` : undefined
      })
    } catch (e) {
      const cause = (e as { lastError?: Error }).lastError ?? (e as Error)
      this.setState({
        status: 'unavailable',
        attempt: this.state.attempt,
        maxAttempts: this.state.maxAttempts,
        message: cause instanceof SchemaTooOldError ? cause.message : (e as Error).message,
        schema: cause instanceof SchemaTooOldError ? 'older' : undefined
      })
    }
  }

  private check(pool: pg.Pool): Promise<SchemaCheck> {
    return (this.deps.checkSchema ?? ((p) => checkSchema(p)))(pool)
  }

  /**
   * 以應用帳號探測：能連線且版本不比本程式舊就直接使用。
   * 連不上、帳號或資料庫尚未建立、版本較舊都回傳 null，交給管理帳號的 migration 處理。
   */
  private async probeReady(): Promise<{ pool: pg.Pool; schema: SchemaCheck } | null> {
    const pool = this.deps.createPool(this.cfg)
    try {
      await ping(pool)
      const schema = await this.check(pool)
      if (schema.status !== 'older') return { pool, schema }
    } catch {
      // 交給 migration 重新建立帳號／資料庫；真正的連線問題會在那裡回報
    }
    await pool.end().catch(() => {})
    return null
  }

  async stop(): Promise<void> {
    const p = this.pool
    this.pool = null
    this.setState({ status: 'idle', attempt: 0, maxAttempts: 0 })
    await p?.end().catch(() => {})
  }
}
