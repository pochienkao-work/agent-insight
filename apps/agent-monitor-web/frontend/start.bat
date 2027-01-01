@echo off
setlocal
rem AgentMonitorWeb frontend (Vite dev server, :5173; /api is proxied to http://127.0.0.1:8000).
rem Prerequisites: Node.js, pnpm.

cd /d "%~dp0"

if not exist "node_modules" (
    echo [frontend] Installing dependencies...
    call pnpm install || goto :fail
)

echo Starting frontend: http://localhost:5173
call pnpm dev
endlocal
exit /b %errorlevel%

:fail
echo [ERROR] Setup failed. See the messages above.
pause
exit /b 1
