@echo off
rem AgentMonitorWeb: start backend and frontend, each in its own window.
rem Each part can also be started alone: backend\start.bat / frontend\start.bat.

set "ROOT=%~dp0"

start "AgentMonitorWeb - backend" cmd /k ""%ROOT%backend\start.bat""
start "AgentMonitorWeb - frontend" cmd /k ""%ROOT%frontend\start.bat""

echo Backend  : http://127.0.0.1:8000
echo Frontend : http://localhost:5173
echo Both services were started in separate windows. Close those windows to stop them.
exit /b 0
