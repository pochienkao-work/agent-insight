; NSIS 安裝程式的自訂 hook（tauri.conf.json 的 bundle.windows.nsis.installerHooks）。
; Tauri 範本的「刪除應用程式資料」只清除 com.agentinsight.desktop，本程式的設定檔與資料庫
; 位於 AgentInsight 目錄，須另行刪除。更新安裝時不刪除。
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    RmDir /r "$APPDATA\AgentInsight"
    RmDir /r "$LOCALAPPDATA\AgentInsight"
  ${EndIf}
!macroend
