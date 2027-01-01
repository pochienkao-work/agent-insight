import { ref } from 'vue'
import { isAgentFilter, type AgentFilter } from '../shared/sources'

// 全域 Agent 切換器的狀態：全部／Claude／Codex／Gemini／Antigravity／Copilot。選擇會記住，重開 App 後仍維持。
const KEY = 'agent-monitor:agent-filter'

function read(): AgentFilter {
  try {
    const v = localStorage.getItem(KEY)
    return isAgentFilter(v) ? v : 'all'
  } catch {
    return 'all' // 無法讀取（例如瀏覽器隱私設定）時預設為全部
  }
}

export const agentFilter = ref<AgentFilter>(read())

export function setAgentFilter(v: AgentFilter): void {
  agentFilter.value = v
  try {
    localStorage.setItem(KEY, v)
  } catch {
    /* 無法儲存時僅本次有效 */
  }
}

/** 呼叫統計 API 時附加的來源參數：選「全部」時不帶參數，與未篩選時的呼叫完全相同 */
export function agentArgs(): [AgentFilter] | [] {
  return agentFilter.value === 'all' ? [] : [agentFilter.value]
}

/** 查詢參數物件用：選「全部」時不帶 source */
export function agentParam(): { source?: AgentFilter } {
  return agentFilter.value === 'all' ? {} : { source: agentFilter.value }
}
