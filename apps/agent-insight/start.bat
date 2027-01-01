@echo off
chcp 65001 >nul
rem Agent Insight 開發啟動（README 模式 A：本機 mock Ingest，不需 Docker）。停止請執行 stop.bat。
setlocal
cd /d "%~dp0"
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
set "EXE=%CD%\src-tauri\target\debug\agent-insight.exe"
rem 與模式 B 分開：mock 一律回覆成功，資料會被標記為已上報
set "AGENT_INSIGHT_CONFIG=%TEMP%\ai-config-mock.json"
set "AGENT_INSIGHT_DATA_DIR=%TEMP%\ai-data-mock"

tasklist /FI "IMAGENAME eq agent-insight.exe" /NH 2>nul | "%SystemRoot%\System32\find.exe" /I "agent-insight.exe" >nul
if not errorlevel 1 (
  echo Agent Insight is already running. To restart it, run stop.bat first.
  exit /b 0
)
where node >nul 2>nul || (echo node not found. Please install Node.js first. & goto failed)
where pnpm >nul 2>nul || (echo pnpm not found. & goto failed)
where cargo >nul 2>nul || (echo cargo not found. Please install Rust first. & goto failed)
where python >nul 2>nul || (echo python not found. & goto failed)

if not exist "node_modules" call pnpm install
if errorlevel 1 goto failed
rem 每次都建置（增量建置很快）：cargo test 會留下沒有內嵌畫面的 debug 執行檔
echo Building... the first build takes a few minutes.
call pnpm tauri build --debug --no-bundle
if errorlevel 1 (echo Build failed. & goto failed)

rem 以下 Token 與密碼是本機開發用假資料
node dev/make_config.mjs "%AGENT_INSIGHT_CONFIG%" http://127.0.0.1:8111 good-token demo-password
if errorlevel 1 goto failed
netstat -ano -p tcp | "%SystemRoot%\System32\find.exe" "127.0.0.1:8111 " | "%SystemRoot%\System32\find.exe" "LISTENING" >nul
if errorlevel 1 (
  start "Agent Insight mock Ingest" /min python dev/mock_ingest.py good-token 8111
) else (
  echo A service is already listening on port 8111; reusing it.
)

start "" "%EXE%"
echo Agent Insight started (mode A). Administrator password: demo-password
echo Data directory: %AGENT_INSIGHT_DATA_DIR%
echo Note: real agent records on this computer are read; data is written only to the directory above.
exit /b 0

:failed
pause
exit /b 1
