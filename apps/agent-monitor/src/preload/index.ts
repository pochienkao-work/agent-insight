import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type AgentMonitorApi, type DbState } from '../shared/types'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args)

const subscribe =
  <T>(channel: string) =>
  (cb: (v: T) => void): (() => void) => {
    const handler = (_e: unknown, v: T) => cb(v)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  }

// 只開放具名方法，不暴露 ipcRenderer 本身
const api: AgentMonitorApi = {
  getStatus: () => invoke(IPC.getStatus),
  getDbState: () => invoke(IPC.getDbState),
  retryDatabase: () => invoke(IPC.retryDatabase),
  onDbState: subscribe<DbState>(IPC.dbStateChanged),

  getOverview: (source) => invoke(IPC.getOverview, source),
  getTokenStats: (range, source) => invoke(IPC.getTokenStats, range, source),
  getProjectStats: (range, source) => invoke(IPC.getProjectStats, range, source),
  getSkillStats: (range, source) => invoke(IPC.getSkillStats, range, source),
  getHourlyStats: (range, source) => invoke(IPC.getHourlyStats, range, source),
  searchMessages: (params) => invoke(IPC.searchMessages, params),
  listSessions: (params) => invoke(IPC.listSessions, params),
  getSessionDetail: (id) => invoke(IPC.getSessionDetail, id),
  getSessionOutputs: (id) => invoke(IPC.getSessionOutputs, id),

  getSettings: () => invoke(IPC.getSettings),
  setScanInterval: (m) => invoke(IPC.setScanInterval, m),
  savePrice: (input) => invoke(IPC.savePrice, input),
  getScanStatus: () => invoke(IPC.getScanStatus),
  startImport: (sources) => invoke(IPC.startImport, sources),
  onScanProgress: subscribe(IPC.scanProgress),
  onScanFinished: subscribe(IPC.scanFinished),

  getConnection: () => invoke(IPC.getConnection),
  testConnection: (input) => invoke(IPC.testConnection, input),
  saveConnection: (input) => invoke(IPC.saveConnection, input),
  verifyAdminPassword: (password) => invoke(IPC.verifyAdminPassword, password),
  changeAdminPassword: (current, next) => invoke(IPC.changeAdminPassword, current, next),
  getUserInfo: () => invoke(IPC.getUserInfo),
  getSourceGaps: () => invoke(IPC.getSourceGaps),
  getTransferStatus: () => invoke(IPC.getTransferStatus),
  startTransfer: () => invoke(IPC.startTransfer),
  onTransferProgress: subscribe(IPC.transferProgress)
}

contextBridge.exposeInMainWorld('api', api)
