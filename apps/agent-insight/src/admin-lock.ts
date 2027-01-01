// 「設定」的解鎖狀態：只存在畫面程序記憶體，離開設定頁或重開程式即重新上鎖
let unlocked = false

export const isAdminUnlocked = (): boolean => unlocked
export const unlockAdmin = (): void => {
  unlocked = true
}
export const lockAdmin = (): void => {
  unlocked = false
}
