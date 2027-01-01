import { app, ipcMain } from 'electron'
import type { LoadedConfig } from './config'
import { applyConnectionInput, nextPreviousLocal, saveConnectionToFile, testConnection, toConnectionView, validateConnectionInput } from './connection'
import { AdminLockedError, changeAdminPassword, verifyAdminPassword } from './admin-auth'
import { detectSourceGaps } from './diagnostics/source-gaps'
import { getIdentity } from './identity'
import { isLocalHost } from './privacy/host'
import { TransferManager } from './migration/transfer'
import type { DatabaseService } from './db/service'
import { getEffectiveInterval, setScanInterval } from './app-settings'
import { listPriceSummaries, savePrice, ValidationError } from './prices'
import { getOverview } from './queries/overview'
import {
  getSessionDetail,
  getSessionOutputs,
  listSessions,
  searchMessages
} from './queries/sessions'
import { getHourlyStats, getProjectStats, getSkillStats, getTokenStats } from './queries/stats'
import type { QueryScope } from './queries/scope'
import { isRangeKey, localTimezone, resolveRange } from './queries/time'
import type { Scanner } from './scan/scanner'
import { buildSourceRoots } from './sources'
import type { ScanScheduler } from './scan/scheduler'
import { getSetting, SETTING_KEYS } from './settings'
import type { ScanStatus } from '../shared/scan'
import { isSourceId } from '../shared/sources'
import type { IpcError, IpcResult } from '../shared/types'
import { IPC } from '../shared/types'
import type { ListSessionsParams, RangeKey, SearchParams } from '../shared/stats'
import type { SettingsView } from '../shared/settings'
import { markConfigFileSaved, MAX_INTERVAL_MINUTES, MIN_INTERVAL_MINUTES } from './config'

export interface IpcDeps {
  database: DatabaseService
  scanner: Scanner
  scheduler: ScanScheduler
  config: LoadedConfig
  /** 傳送事件到畫面 */
  send: (channel: string, payload: unknown) => void
  /** 歷史遷移管理（可注入以便測試） */
  transfer?: TransferManager
  /** 儲存連線設定後呼叫（例如觸發一次掃描） */
  onConnectionChanged?: () => void
}

class NotReadyError extends Error {}

function toError(e: unknown): IpcError {
  if (e instanceof NotReadyError) return { code: 'DB_NOT_READY', message: '資料庫尚未就緒' }
  if (e instanceof ValidationError) return { code: 'VALIDATION', message: e.message }
  if (e instanceof AdminLockedError) return { code: 'BUSY', message: e.message }
  const msg = (e as Error)?.message ?? String(e)
  if (/掃描進行中|遷移進行中/.test(msg)) return { code: 'BUSY', message: msg }
  if (/只能讀取|不需要遷移|找不到原本的本機/.test(msg)) return { code: 'VALIDATION', message: msg }
  // 不把內部細節（SQL、路徑）原樣暴露給畫面，完整錯誤只留在主程序日誌
  console.error('[ipc]', e)
  return { code: 'INTERNAL', message: '發生未預期的錯誤，詳細內容請查看應用程式日誌' }
}

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '')
const int = (v: unknown, def: number): number => (Number.isFinite(v as number) ? Math.floor(v as number) : def)
const range = (v: unknown): RangeKey => (isRangeKey(v) ? v : 'today')
/** 畫面傳來的來源篩選：只接受已知的 Agent 代碼，其餘一律視為「全部」 */
const scopeOf = (v: unknown): QueryScope => ({ source: isSourceId(v) ? v : undefined })

export function registerDataIpc(deps: IpcDeps): void {
  const { database, scanner, scheduler, config } = deps
  const transfer = deps.transfer ?? new TransferManager()

  const pool = () => {
    if (!database.isReady()) throw new NotReadyError()
    return database.getPool()
  }

  /** 包裝處理器：統一回傳 { ok, data | error }，並確保資料庫就緒 */
  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => Promise<R> | R) => {
    ipcMain.handle(channel, async (_e, ...args): Promise<IpcResult<R>> => {
      try {
        return { ok: true, data: await fn(...(args as A)) }
      } catch (e) {
        return { ok: false, error: toError(e) }
      }
    })
  }

  // 所有查詢都限定在本人本機的資料（FR-10）；source 為選用的來源 Agent 篩選（省略＝全部）
  handle(IPC.getOverview, (source: unknown) => getOverview(pool(), new Date(), localTimezone(), scopeOf(source)))
  handle(IPC.getTokenStats, (r: unknown, source: unknown) => getTokenStats(pool(), resolveRange(range(r)), scopeOf(source)))
  handle(IPC.getProjectStats, (r: unknown, source: unknown) =>
    getProjectStats(pool(), resolveRange(range(r)), undefined, scopeOf(source))
  )
  handle(IPC.getSkillStats, (r: unknown, source: unknown) => getSkillStats(pool(), resolveRange(range(r)), scopeOf(source)))
  handle(IPC.getHourlyStats, (r: unknown, source: unknown) =>
    getHourlyStats(pool(), resolveRange(range(r)), localTimezone(), scopeOf(source))
  )
  handle(IPC.searchMessages, (p: Partial<SearchParams> | undefined) =>
    searchMessages(
      pool(),
      {
        q: str(p?.q, 200),
        limit: int(p?.limit, 20),
        offset: int(p?.offset, 0),
        range: isRangeKey(p?.range) ? p.range : 'all'
      },
      new Date(),
      scopeOf(p?.source)
    )
  )
  handle(IPC.listSessions, (p: Partial<ListSessionsParams> | undefined) =>
    listSessions(
      pool(),
      {
        limit: int(p?.limit, 50),
        offset: int(p?.offset, 0),
        projectId: Number.isInteger(p?.projectId) ? p!.projectId : undefined,
        range: isRangeKey(p?.range) ? p.range : 'all'
      },
      new Date(),
      scopeOf(p?.source)
    )
  )
  handle(IPC.getSessionDetail, (id: unknown) => getSessionDetail(pool(), str(id, 200)))
  handle(IPC.getSessionOutputs, (id: unknown) => getSessionOutputs(pool(), str(id, 200)))

  // ---- 設定 ----
  handle(IPC.getSettings, async (): Promise<SettingsView> => {
    const db = pool()
    const eff = await getEffectiveInterval(db, config.config.scan.intervalMinutes)
    return {
      scanIntervalMinutes: eff.minutes,
      intervalSource: eff.source,
      minIntervalMinutes: MIN_INTERVAL_MINUTES,
      maxIntervalMinutes: MAX_INTERVAL_MINUTES,
      configPath: config.path,
      configSource: config.source,
      projectsDir: config.config.scan.projectsDir,
      sourceDirs: buildSourceRoots(config.config.scan).map((r) => ({ source: r.adapter.id, dir: r.root })),
      prices: await listPriceSummaries(db),
      pricesReadOnly: !isLocalHost(config.config.database.host)
    }
  })
  handle(IPC.setScanInterval, async (m: unknown) => {
    const v = await setScanInterval(pool(), m)
    await scheduler.reschedule() // 下一次掃描依新的間隔
    return v
  })
  handle(IPC.savePrice, (input: unknown) => {
    if (!isLocalHost(config.config.database.host)) throw new ValidationError('共用資料庫的模型單價由 AgentMonitorWeb 管理者統一維護，這裡只能檢視。')
    return savePrice(pool(), input as any)
  })

  // ---- 掃描與手動匯入 ----
  const status = async (): Promise<ScanStatus> => {
    const baseline = database.isReady() ? await getSetting<string>(database.getPool(), SETTING_KEYS.baselineDoneAt) : undefined
    return {
      running: scanner.isRunning,
      mode: scanner.currentMode,
      progress: scanner.progress,
      lastSummary: scanner.lastSummary,
      lastError: scanner.lastError,
      baselineDoneAt: baseline ?? null
    }
  }
  handle(IPC.getScanStatus, status)
  handle(IPC.startImport, (sources: unknown) => {
    pool()
    if (!database.canWrite()) throw new Error('資料庫版本較新，目前只能讀取，無法匯入。請更新 AgentMonitor。')
    const only = Array.isArray(sources) ? sources.filter(isSourceId) : []
    // 在背景執行；進度與結果以事件通知畫面
    let last = 0
    scanner
      .runImport({
        sources: only.length > 0 ? only : undefined,
        onProgress: () => {
          const now = Date.now()
          if (now - last < 250) return // 限制事件頻率
          last = now
          void status().then((s) => deps.send(IPC.scanProgress, s))
        }
      })
      .then(async (summary) => {
        deps.send(IPC.scanProgress, await status())
        deps.send(IPC.scanFinished, { summary })
      })
      .catch((e: Error) => deps.send(IPC.scanFinished, { error: e.message }))
    return null
  })

  // ---- 資料庫連線（FR-12）：不需要資料庫就緒，連不上時也要能修改設定 ----
  const connectionView = () => toConnectionView(config.config, config.path)
  handle(IPC.getConnection, () => connectionView())
  handle(IPC.testConnection, (input: unknown) => testConnection(config.config.database, validateConnectionInput(input)))
  handle(IPC.saveConnection, async (input: unknown) => {
    const next = applyConnectionInput(config.config.database, validateConnectionInput(input))
    const prev = nextPreviousLocal(config.config, next)
    saveConnectionToFile(config.path, next, prev)
    markConfigFileSaved(config)
    config.config.database = next
    if (prev === null) delete config.config.previousLocal
    else if (prev) config.config.previousLocal = prev
    await database.reconfigure(next)
    deps.onConnectionChanged?.()
    return connectionView()
  })

  // ---- 管理者密碼：驗證不需要資料庫就緒，連不上時仍要能進入設定修改連線 ----
  handle(IPC.verifyAdminPassword, (password: unknown) => verifyAdminPassword(database.isReady() ? database.getPool() : null, password))
  handle(IPC.changeAdminPassword, async (current: unknown, next: unknown) => {
    const db = pool()
    if (!database.canWrite()) throw new ValidationError('資料庫版本較新，目前只能讀取，無法變更密碼。請更新 AgentMonitor。')
    await changeAdminPassword(db, current, next)
    return null
  })

  // ---- 使用者／基本資料（FR-09） ----
  handle(IPC.getUserInfo, () => ({ ...getIdentity(), version: app.getVersion() }))

  // ---- 資料來源缺口：只讀取本機檔案的有無與 telemetry 開關，不修改任何設定 ----
  handle(IPC.getSourceGaps, () => detectSourceGaps({ codexDir: config.config.scan.codexDir || undefined }))

  // ---- 歷史遷移（FR-15） ----
  handle(IPC.getTransferStatus, () => ({ ...transfer.status }))
  handle(IPC.startTransfer, () => {
    pool()
    if (!database.canWrite()) throw new Error('資料庫版本較新，目前只能讀取，無法遷移。請更新 AgentMonitor。')
    // 在背景執行；進度以事件通知畫面
    void transfer
      .run({
        previousLocal: config.config.previousLocal,
        targetHost: config.config.database.host,
        target: database.getPool(),
        onChange: (st) => deps.send(IPC.transferProgress, st)
      })
      .catch((e: Error) => deps.send(IPC.transferProgress, { ...transfer.status, state: 'failed', error: e.message }))
    return null
  })
}
