@echo off
setlocal
rem AgentMonitorWeb backend (FastAPI, :8000).
rem Prerequisites: Python; backend\.env configured; dev DB is up (apps\agent-monitor: pnpm db:up).

cd /d "%~dp0"

if not exist ".env" (
    echo [ERROR] %~dp0.env not found. Copy .env.example to .env and fill it in first.
    pause
    exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
    echo [backend] Creating virtual environment...
    python -m venv .venv || goto :fail
    echo [backend] Installing dependencies...
    ".venv\Scripts\python.exe" -m pip install -r requirements-dev.txt || goto :fail
)

echo Starting backend: http://127.0.0.1:8000
".venv\Scripts\python.exe" -m uvicorn app.main:app_factory --factory --port 8000
endlocal
exit /b %errorlevel%

:fail
echo [ERROR] Setup failed. See the messages above.
pause
exit /b 1
