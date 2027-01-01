// 以 Tauri invoke 實作 window.api，讓沿用自 AgentMonitor 的畫面不必改動呼叫方式
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Gate, InsightApi } from './shared/types'
import type { ScanStatus } from './shared/conversation'

const subscribe =
  <T>(event: string) =>
  (cb: (v: T) => void): (() => void) => {
    const off = listen<T>(event, (e) => cb(e.payload))
    return () => void off.then((f) => f())
  }

export const tauriApi: InsightApi = {
  getGate: () => invoke('get_gate'),
  retryGate: () => invoke('retry_gate'),
  onGate: subscribe<Gate>('gate:changed'),
  onDataChanged: subscribe<void>('data:changed'),

  getOverview: (source) => invoke('get_overview', { source }),
  getTokenStats: (range, source) => invoke('get_token_stats', { range, source }),
  getProjectStats: (range, source) => invoke('get_project_stats', { range, source }),
  getSkillStats: (range, source) => invoke('get_skill_stats', { range, source }),
  getHourlyStats: (range, source) => invoke('get_hourly_stats', { range, source }),

  verifyAdminPassword: (password) => invoke('verify_admin_password', { password }),
  lockAdmin: () => invoke('lock_admin'),

  listProjects: () => invoke('list_projects'),
  listSessions: (filter) => invoke('list_sessions', { filter }),
  getConversation: (sessionId) => invoke('get_conversation', { sessionId }),
  setCategory: (sessionId, category) => invoke('set_category', { sessionId, category }),

  getSettings: () => invoke('get_settings'),
  setKeep: (kind, enabled, acknowledged) => invoke('set_keep', { kind, enabled, acknowledged }),
  getSourceGaps: () => invoke('get_source_gaps'),
  getUserInfo: () => invoke('get_user_info'),
  getScanStatus: () => invoke('get_scan_status'),
  startScan: (full) => invoke('start_scan', { full }),
  onScanProgress: subscribe<ScanStatus>('scan:progress')
}
