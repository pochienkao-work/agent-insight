#Requires -Version 7
<#
.SYNOPSIS
  首次啟動 AgentInsight Ingest Service（可重複執行）。
.DESCRIPTION
  依序：確認 .env 的 AMW_INGEST_DB_PASSWORD（沒有就隨機產生）→ 建立 amw_ingest 資料庫角色
  → 配發 Token 並產生 config.json → 啟動 ingest 容器 → 健康檢查 → 安裝設定檔。
  前提：db 容器已在執行、public migration 已到 009、主機有 Python 3。
  配發對象是目前電腦與帳號時，會把 config.json 複製到 %APPDATA%\AgentInsight\（-NoInstall 可略過）。
  之後啟動 Agent Insight 就會上傳本機既有的全部對話紀錄。
.EXAMPLE
  pwsh ingest/first-start.ps1
.EXAMPLE
  pwsh ingest/first-start.ps1 -HostName PC-01 -OsUser alice -BaseUrl https://ingest.example.internal
#>
param(
    [string]$HostName = [System.Net.Dns]::GetHostName(),
    [string]$OsUser = $env:USERNAME,
    # 預設為本機位址；給其他電腦使用時須是 HTTPS 反向代理網址
    [string]$BaseUrl,
    # 只配發，不複製到目前使用者的 %APPDATA%
    [switch]$NoInstall
)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

function Assert-Exit([string]$step) {
    if ($LASTEXITCODE -ne 0) { throw "$step 失敗（exit $LASTEXITCODE）" }
}

function Get-EnvValue([string]$name) {
    $line = Get-Content .env | Where-Object { $_ -match "^\s*$name\s*=" } | Select-Object -Last 1
    if ($line) { ($line -split '=', 2)[1].Trim().Trim('"', "'") }
}

if (-not (Test-Path .env)) { throw '找不到 .env（在 apps/agent-monitor-web）' }
python --version | Out-Null; Assert-Exit '檢查 Python'
if (-not (docker compose ps -q --status running db)) { throw 'db 容器未執行，請先 docker compose up -d' }

Write-Host '1/4 資料庫角色密碼'
$password = Get-EnvValue 'AMW_INGEST_DB_PASSWORD'
if (-not $password) {
    $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'.ToCharArray()
    $password = -join (1..32 | ForEach-Object { $chars[[System.Security.Cryptography.RandomNumberGenerator]::GetInt32($chars.Length)] })
    Add-Content .env "`nAMW_INGEST_DB_PASSWORD=$password"
    Write-Host '    .env 沒有設定，已隨機產生並寫入'
}
if ($password.Length -lt 12) { throw '.env 的 AMW_INGEST_DB_PASSWORD 少於 12 個字元' }

Write-Host '2/4 建立 amw_ingest 角色'
try {
    $env:AMW_INGEST_DB_PASSWORD = $password
    docker compose cp ingest/sql/create_ingest_role.sql db:/tmp/create_ingest_role.sql; Assert-Exit '複製角色腳本'
    docker compose exec -T -e AMW_INGEST_DB_PASSWORD db psql -q -U postgres -d agent_monitor -v ON_ERROR_STOP=1 -f /tmp/create_ingest_role.sql
    Assert-Exit '建立角色'
}
finally {
    Remove-Item Env:AMW_INGEST_DB_PASSWORD -ErrorAction SilentlyContinue
}

$port = Get-EnvValue 'INGEST_PORT'
if (-not $port) { $port = 9091 }
if (-not $BaseUrl) { $BaseUrl = "http://127.0.0.1:$port" }

Write-Host '3/4 配發 Token 與 config.json'
$folder = "${HostName}_$OsUser" -replace '[^\w.-]', '_'
$config = Join-Path $PWD "ingest/secrets/provisioned/$folder/config.json"
if (Test-Path $config) {
    Write-Host '    設定檔已存在，沿用（要重新配發請先撤銷舊 Token 並刪除舊檔）'
}
else {
    python ingest/provision.py --base-url $BaseUrl --hostname $HostName --os-user $OsUser
    Assert-Exit '配發設定檔'
}

Write-Host '4/4 啟動 ingest 容器'
docker compose --profile ingest up -d --build --no-deps ingest; Assert-Exit '啟動 ingest'
$healthy = $false
foreach ($i in 1..30) {
    try { $healthy = (Invoke-RestMethod "http://127.0.0.1:$port/api/ingest/health" -TimeoutSec 3).status -eq 'ok' } catch { }
    if ($healthy) { break }
    Start-Sleep -Seconds 2
}
if (-not $healthy) { throw 'ingest 未通過健康檢查，請看 docker compose logs ingest' }

Write-Host "`n完成。Ingest Service：http://127.0.0.1:$port"
Write-Host "設定檔：$config"

$isSelf = $HostName -ceq [System.Net.Dns]::GetHostName() -and $OsUser -ceq $env:USERNAME
if ($isSelf -and -not $NoInstall) {
    $dir = Join-Path $env:APPDATA 'AgentInsight'
    $target = Join-Path $dir 'config.json'
    New-Item -ItemType Directory -Force $dir | Out-Null
    if ((Test-Path $target) -and (Get-FileHash $target).Hash -ne (Get-FileHash $config).Hash) {
        $backup = "$target.$(Get-Date -Format 'yyyyMMdd-HHmmss').bak"
        Copy-Item $target $backup
        Write-Host "原有設定檔已備份：$backup"
    }
    Copy-Item $config $target -Force
    Write-Host "已安裝到：$target"
    Write-Host '啟動 Agent Insight（已在執行請先從系統匣「退出」）後，會上傳本機既有的全部對話紀錄。'
}
else {
    Write-Host '下一步（在使用者電腦，確認已完成告知與同意後）：'
    Write-Host '  把上述設定檔放到 %APPDATA%\AgentInsight\config.json'
}
