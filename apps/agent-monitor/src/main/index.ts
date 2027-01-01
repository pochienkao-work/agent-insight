import { app, BrowserWindow, ipcMain, Menu, nativeImage, Tray } from 'electron'
import { join } from 'node:path'
import { IPC, type AppStatus } from '../shared/types'
import { loadConfig, resolveConfigPath, type LoadedConfig } from './config'
import { DatabaseService, isConnectionError } from './db/service'
import { connectionLossIn } from './scan/outage'
import { Scanner } from './scan/scanner'
import { buildSourceRoots } from './sources'
import { ScanScheduler } from './scan/scheduler'
import { getEffectiveInterval } from './app-settings'
import { registerDataIpc } from './ipc'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let loaded: LoadedConfig
let database: DatabaseService
let scanner: Scanner
let scheduler: ScanScheduler

// 開機自動啟動時帶此參數：只縮在系統匣，不彈出主視窗
const HIDDEN_ARG = '--hidden'
const startHidden = process.argv.includes(HIDDEN_ARG)

const iconPath = join(__dirname, '../../resources/icon.png')
const trayIconPath = join(__dirname, '../../resources/tray.png')

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    title: 'Agent Coaching',
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow.once('ready-to-show', () => {
    if (process.env.AGENT_MONITOR_SMOKE !== '1' && !startHidden) mainWindow?.show()
  })

  // 關閉視窗時縮到系統匣，不結束程式
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  // 不允許開新視窗或導覽到外部網址
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (e, url) => {
    const dev = process.env.ELECTRON_RENDERER_URL
    if (!(dev && url.startsWith(dev)) && !url.startsWith('file://')) e.preventDefault()
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function showWindow(): void {
  if (!mainWindow) return createWindow()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createTray(): void {
  tray = new Tray(nativeImage.createFromPath(trayIconPath).resize({ width: 16, height: 16, quality: 'best' }))
  tray.setToolTip('Agent Monitor')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '開啟 Agent Monitor', click: showWindow },
      { type: 'separator' },
      {
        label: '結束',
        click: () => {
          isQuitting = true
          app.quit()
        }
      }
    ])
  )
  tray.on('click', showWindow)
}

// 安裝後首次啟動起註冊開機自動啟動（寫入使用者的 Run 登錄，不需系統管理員權限）。
// 只在打包版註冊，避免開發模式把 electron.exe 寫進開機項目；使用者在工作管理員停用後不會被覆蓋。
function registerAutoStart(): void {
  if (!app.isPackaged || process.platform !== 'win32') return
  try {
    app.setLoginItemSettings({ openAtLogin: true, args: [HIDDEN_ARG] })
  } catch (e) {
    console.warn(`[autostart] 註冊開機自動啟動失敗：${(e as Error).message}`)
  }
}

function registerIpc(): void {
  ipcMain.handle(IPC.getStatus, (): AppStatus => ({
    version: app.getVersion(),
    configSource: loaded.source,
    configPath: loaded.path,
    warnings: loaded.warnings
  }))
  ipcMain.handle(IPC.getDbState, () => database.state)
  ipcMain.handle(IPC.retryDatabase, async () => {
    await database.start()
    return database.state
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showWindow)

  app.whenReady().then(() => {
    loaded = loadConfig(resolveConfigPath(app.getPath('appData')))
    database = new DatabaseService(loaded.config.database)
    database.onChange((state) => mainWindow?.webContents.send(IPC.dbStateChanged, state))
    scanner = new Scanner(
      () => database.getPool(),
      () => buildSourceRoots(loaded.config.scan)
    )
    scheduler = new ScanScheduler({
      // 使用者在設定畫面改過的間隔優先於設定檔
      getIntervalMinutes: async () => {
        if (!database.isReady()) return loaded.config.scan.intervalMinutes
        return (await getEffectiveInterval(database.getPool(), loaded.config.scan.intervalMinutes)).minutes
      },
      // 連不上時，每個週期都會自動再嘗試連線
      ensureDatabase: async () => {
        await database.start()
        // 資料庫版本比本程式新時只能讀取，不寫入新資料
        return database.canWrite()
      },
      runScan: async () => {
        // 記下這輪使用的連線池：失敗時只處理這個連線池，避免誤關使用者剛重新設定的新連線
        const pool = database.isReady() ? database.getPool() : null
        try {
          const summary = await scanner.runIncremental()
          // 掃描途中資料庫中斷：各檔案的錯誤被收進摘要而不是丟出。進度沒有前進，下個週期會從原位置補收。
          const down = connectionLossIn(summary)
          if (down) await database.markUnavailable(down, pool)
          return summary
        } catch (e) {
          if (isConnectionError(e)) await database.markUnavailable(e as Error, pool)
          throw e
        }
      },
      onResult: (r) => {
        if (r.ok) {
          const st = r.summary.stats
          console.log(
            `[scan] ${r.summary.baseline ? '基準線' : '增量'} files=${r.summary.filesTotal} new=${st.messagesNew} failed=${r.summary.filesFailed} ${r.summary.durationMs}ms`
          )
        } else console.warn(`[scan] 略過：${r.reason}`)
      }
    })
    registerIpc()
    registerDataIpc({
      database,
      scanner,
      scheduler,
      config: loaded,
      send: (channel, payload) => mainWindow?.webContents.send(channel, payload),
      // 儲存連線設定並重新連線後，立即掃描一次
      onConnectionChanged: () => void scheduler.runNow()
    })
    // 不顯示視窗上方的選單列（File/Edit/View/Window）
    Menu.setApplicationMenu(null)
    registerAutoStart()
    createWindow()
    createTray()
    // 不阻塞視窗開啟：連線、migration 與第一次掃描都在背景進行，狀態由畫面橫幅顯示
    if (process.env.AGENT_MONITOR_SMOKE !== '1') scheduler.start()
    else void database.start()

    // 自動化驗證用：指定秒數後自動結束
    const autoQuit = Number(process.env.AGENT_MONITOR_AUTO_QUIT_SEC)
    if (autoQuit > 0) {
      setTimeout(() => {
        isQuitting = true
        app.quit()
      }, autoQuit * 1000)
    }

    if (process.env.AGENT_MONITOR_SMOKE === '1') {
      mainWindow?.webContents.once('did-finish-load', async () => {
        const title = await mainWindow?.webContents.executeJavaScript('document.title')
        const nav = await mainWindow?.webContents.executeJavaScript(
          'document.querySelectorAll("nav a").length'
        )
        await new Promise<void>((resolve) => {
          const done = () => database.state.status === 'ready' || database.state.status === 'unavailable'
          if (done()) return resolve()
          const off = database.onChange(() => {
            if (done()) {
              off()
              resolve()
            }
          })
          setTimeout(resolve, 30000)
        })
        console.log(
          `SMOKE_OK title=${title} navLinks=${nav} tray=${tray ? 'yes' : 'no'} db=${database.state.status} attempts=${database.state.attempt}/${database.state.maxAttempts}`
        )
        isQuitting = true
        app.quit()
      })
    }
  })

  app.on('before-quit', () => {
    isQuitting = true
    scheduler?.stop()
    void database?.stop()
  })

  // 常駐程式：所有視窗關閉時不結束（視窗只會隱藏）
  app.on('window-all-closed', () => { })
}
