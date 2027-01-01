import { onUnmounted } from 'vue'

/**
 * 資料庫連線就緒時重新載入畫面。
 * 應用程式啟動時畫面可能比資料庫先就緒，這時第一次載入會得到「資料庫尚未就緒」；
 * 不重新載入的話，畫面會一直停在錯誤狀態。請在 onMounted 的「第一次載入之前」呼叫。
 */
export function useReloadOnDbReady(reload: () => void | Promise<void>): void {
  const off = window.api.onDbState((s) => {
    if (s.status === 'ready') void reload()
  })
  onUnmounted(off)
}
