@echo off
chcp 65001 >nul
rem 停止 start.bat（模式 A）啟動的 Agent Insight 與 mock Ingest。不影響 AgentMonitor。
setlocal
tasklist /FI "IMAGENAME eq agent-insight.exe" /NH 2>nul | "%SystemRoot%\System32\find.exe" /I "agent-insight.exe" >nul
if errorlevel 1 (
  echo Agent Insight is not running.
) else (
  taskkill /IM agent-insight.exe /T /F >nul && echo Agent Insight stopped.
)
rem 只停止命令列符合本專案 mock 服務的 python
powershell -NoProfile -Command "$p = @(Get-CimInstance Win32_Process -Filter \"Name like 'python%%'\" | Where-Object { $_.CommandLine -like '*mock_ingest.py good-token 8111*' }); $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; if ($p.Count) { 'Mock Ingest stopped.' } else { 'Mock Ingest is not running.' }"
exit /b 0
