import { onUnmounted } from 'vue'

/** 有新資料或啟動閘門放行時重新載入畫面。請在 onMounted 的「第一次載入之前」呼叫。 */
export function useReloadOnDbReady(reload: () => void | Promise<void>): void {
  const offData = window.api.onDataChanged(() => void reload())
  const offGate = window.api.onGate((g) => {
    if (g.canCollect) void reload()
  })
  onUnmounted(() => {
    offData()
    offGate()
  })
}
