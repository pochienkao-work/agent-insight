# Agent Insight

> 以 Rust 重寫的 AI Agent 桌面監控程式，以「專案 → 對話」呈現完整互動紀錄。　版本 0.1.1（開發版，尚未上線）

## 目標

- 功能涵蓋 AgentMonitor。
- 合併「提問歷史」與「Session 產出」：以 Session 提問為主軸加上 Agent 回覆，呈現 Agent 對話面板中看到的互動紀錄。
- 以專案分類對話，並區分對話的任務類別。
- 資料存本機 SQLite，以非同步 HTTP/HTTPS 上報 AgentMonitorWeb 的 Ingest Service（正式環境只用 HTTPS）。

## 技術棧

| 層級 | 技術 | 說明 |
|------|------|------|
| 桌面主程序 | Rust + Tauri 2 | 取代 Electron |
| 前端 | Vue 3、vue-router、Vite、TypeScript | UI 與 Layout 同 AgentMonitor |
| 本機資料庫 | SQLite | 取代直連 PostgreSQL |
| 上報 | 非同步 HTTP/HTTPS | 送至 Ingest Service |
| 接收端 | AgentMonitorWeb 新增的 Ingest Service | 寫入 `public` 資料表 |

## 目錄結構

```
apps/agent-insight/
├─ src/                   # Vue 3 介面（views、components、shared）
├─ src-tauri/             # Rust 主程序（src、migrations、tests、examples）與打包設定
├─ tests/                 # vitest
├─ dev/                   # 驗收腳本、mock Ingest、與 AgentMonitor 對帳
├─ docs/                  # 架構文件
├─ start.bat / stop.bat   # 開發用一鍵啟動與停止
└─ package.json           # 前端相依與指令
```

## 開發階段啟動步驟

### 一鍵啟動（模式 A）

雙擊或在 `apps/agent-insight` 執行 `.\start.bat`：建置 debug 執行檔、產生假資料設定、啟動 mock Ingest 與 Agent Insight；`.\stop.bat` 停止兩者。管理者密碼為 `demo-password`。
修改程式後執行 `.\start.bat update`：先停止執行中的 Agent Insight（含安裝版或其他目錄啟動者）與 mock Ingest，安裝相依套件、重新建置後啟動，確保看到目前目錄的最新結果（不會執行 `git pull`）。
設定檔與資料放在 `%TEMP%\ai-config-mock.json`、`%TEMP%\ai-data-mock`，與下方手動步驟及模式 B 分開（mock 一律回覆成功，資料會被標記為已上報）。

### 0. 前置需求

- Windows（含 WebView2 Runtime）
- Node.js 與 `pnpm`
- Rust stable（MSVC 工具鏈）與 Visual Studio C++ Build Tools
- Python 3（執行本機 mock Ingest 或配發 Token 用）
- Docker（僅在需要對接完整 Ingest Service＋PostgreSQL 時需要）

可先在 PowerShell 確認工具鏈皆在 `PATH` 中（若剛安裝 `rustup` 尚未重開終端機，可先執行 `$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"`）：

```powershell
node --version; pnpm --version; rustc --version; cargo --version; python --version
```

### 1. 安裝前端相依

```powershell
cd apps/agent-insight
pnpm install
```

### 2. 建立開發用設定檔

Agent Insight 不支援純單機模式，啟動前必須有設定檔（含 Ingest 網址、API Token、管理者密碼雜湊），缺少時會停止採集。開發階段建議將設定檔與 SQLite 資料放在暫存目錄，避免影響正式位置（`%APPDATA%\AgentInsight\`）：

```powershell
# 語法：node dev/make_config.mjs <輸出路徑> <baseUrl> <假Token> <管理者密碼>
node dev/make_config.mjs "$env:TEMP\ai-config.json" http://127.0.0.1:8111 good-token demo-password
```

> 以上 `good-token` 與 `demo-password` 僅為本機開發用假資料；正式環境請依[上線檢核清單](../../docs/guides/agent-insight-rollout-checklist.md)第 5 節配發。非 `localhost`／`127.0.0.1`／`::1` 的網址會強制拒絕 `http://`，只允許 `https://`。

### 3. 啟動本機 Ingest 接收端（二選一）

**模式 A：輕量開發（不需 Docker，適合前端／解析／本機畫面開發）**

另開一個 PowerShell 視窗，在 `apps/agent-insight` 啟動本機 mock 服務（只綁 `127.0.0.1`，不寫資料庫，單價為空）：

```powershell
python dev/mock_ingest.py good-token 8111
```

**模式 B：完整對接本機 Ingest Service＋PostgreSQL（測試實際上報與單價同步）**

首次啟動建議直接用〈首次啟動 Ingest Service〉的腳本；以下為手動步驟。

1. 在 `apps/agent-monitor-web` 依 [上線檢核清單](../../docs/guides/agent-insight-rollout-checklist.md) 第 2～3 節備妥 `.env`、建立 `amw_ingest` 角色並啟動容器：
   ```powershell
   cd apps/agent-monitor-web
   docker compose --profile ingest up -d --build ingest
   ```
2. 配發綁定本機電腦名稱與 Windows 帳號的 Token：
   ```powershell
   python ingest/issue_token.py --tokens ingest/secrets/tokens.json --hostname ([System.Net.Dns]::GetHostName()) --os-user $env:USERNAME --days 30
   ```
3. 回到 `apps/agent-insight`，用上一步取得的 Token 重新產生開發設定檔（指向 `http://127.0.0.1:9091`）：
   ```powershell
   node dev/make_config.mjs "$env:TEMP\ai-config.json" http://127.0.0.1:9091 "<剛配發的 Token>" demo-password
   ```
   （亦可參考 `dev/e2e_upload.sh` 的完整自動化流程。）

### 4. 啟動 Agent Insight（二選一）

在 `apps/agent-insight` 的 PowerShell 視窗先指定暫存設定檔與資料目錄：

```powershell
$env:AGENT_INSIGHT_CONFIG = "$env:TEMP\ai-config.json"
$env:AGENT_INSIGHT_DATA_DIR = "$env:TEMP\ai-data"
```

**方式 1：熱重載開發模式（推薦修改前端畫面時使用）**

```powershell
pnpm tauri dev
```

會自動啟動 Vite 開發伺服器（`http://localhost:5183`）並編譯開啟 Tauri 桌面視窗。

**方式 2：建置並執行 debug 執行檔（跑 `dev/*.sh` 驗收腳本前必用）**

```powershell
pnpm tauri build --debug --no-bundle   # 產出 src-tauri\target\debug\agent-insight.exe
.\src-tauri\target\debug\agent-insight.exe
```

> 提醒：`cargo test`／`cargo build` 會以開發模式重建沒有內嵌前端的執行檔；若要執行 `agent-insight.exe` 或 `dev/*.sh` 腳本，需重新跑 `pnpm tauri build --debug --no-bundle`。

### 5. 確認啟動與基本操作

1. **閘門狀態**：啟動後若上方沒有紅色阻擋橫幅，代表設定檔與 Ingest 驗證通過，背景會開始初次全量掃描（讀取本機真實 Agent 紀錄，只寫入 `AGENT_INSIGHT_DATA_DIR` 指定的暫存 SQLite）。
2. **進入設定頁**：點左下角「User → Settings」，輸入步驟 2 的管理者密碼（範例為 `demo-password`），可檢視 Ingest 連線／待上報筆數／單價同步狀態，以及「Save tool results」「Save agent thinking」開關（預設關閉、開啟須確認風險）。
3. **結束程式**：點擊視窗右上角關閉只會縮小至 Windows 系統匣；若要完全結束開發執行個體，請右鍵系統匣圖示選「Quit」（程式有單一執行個體鎖，重開時會直接喚起既有視窗）。

### 常用開發與驗證指令

| 目的 | 指令 |
|------|------|
| 型別檢查與前端測試 | `pnpm typecheck; pnpm test` |
| 前端正式建置 | `pnpm build` |
| Rust 單元與整合測試 | `cargo test --manifest-path src-tauri/Cargo.toml` |
| 建置 Windows NSIS 安裝檔（見〈打包安裝檔〉） | `pnpm dist` |
| Ingest Service 整合測試（於 `apps/agent-monitor-web/ingest`，需 Docker） | `bash tests/run.sh` |

## 打包安裝檔

以 Tauri 內建的 bundler 產生 Windows NSIS 安裝程式（設定見 [src-tauri/tauri.conf.json](src-tauri/tauri.conf.json) 的 `bundle`）。指令均在 `apps/agent-insight` 執行。

### 1. 前置需求

- 同〈0. 前置需求〉的 Node.js、`pnpm`、Rust stable（MSVC）與 Visual Studio C++ Build Tools；打包不需要 Python 與 Docker。
- **第一次打包需要能連到 GitHub**：Tauri 會下載 NSIS 與 `nsis_tauri_utils` 並快取（`%LOCALAPPDATA%\tauri`）。離線環境須先在可連網的電腦打包過一次，再複製快取。
- 本次驗證環境：Node.js 24.22.1、pnpm 12.16.0、cargo 1.101.0（`x86_64-pc-windows-msvc`）。

### 2. 打包前檢查

1. **版本號**：`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 三處的 `version` 須一致；安裝檔檔名取自 `tauri.conf.json`。
2. **關閉正在執行的 release 版** `src-tauri\target\release\agent-insight.exe`，否則檔案被佔用會出現「存取被拒（os error 5）」。
3. **測試**：

```powershell
pnpm install
pnpm typecheck; pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
```

### 3. 打包

```powershell
pnpm dist        # 即 tauri build
```

依序執行：`pnpm build`（前端輸出到 `dist/`）→ Rust release 編譯（前端內嵌到執行檔）→ NSIS 封裝。

| 產出 | 路徑 |
|------|------|
| 安裝檔 | `src-tauri\target\release\bundle\nsis\Agent Insight_<版本>_x64-setup.exe` |
| 單一執行檔 | `src-tauri\target\release\agent-insight.exe` |

`cargo test` 不影響安裝檔：`pnpm dist` 一定重新建置 release 版。

### 4. 確認成品

```powershell
$setup = Get-ChildItem src-tauri\target\release\bundle\nsis\*-setup.exe
$setup | Select-Object Name, Length, LastWriteTime
Get-FileHash $setup -Algorithm SHA256        # 隨安裝檔一併提供，供收件者核對
Get-AuthenticodeSignature $setup | Select-Object Status
```

安裝檔**目前未做程式碼簽章**（狀態為 `NotSigned`），使用者執行時可能出現 Windows SmartScreen 警告。是否需要簽章由資安決定。

### 5. 安裝行為

| 項目 | 行為 |
|------|------|
| 安裝範圍 | 目前使用者（`currentUser`），不需系統管理員權限 |
| 安裝位置 | `%LOCALAPPDATA%\Agent Insight\` |
| 靜默安裝 | 安裝檔加 `/S` 參數 |
| WebView2 | 電腦缺少時由安裝程式下載安裝（需網路） |
| 設定檔 | **安裝檔不含設定檔與 Token**；須由管理者另行配發（見〈配發 config.json〉）到 `%APPDATA%\AgentInsight\config.json`，否則程式停止採集（見[上線檢核清單](../../docs/guides/agent-insight-rollout-checklist.md)第 5 節） |
| 開機自動啟動 | 無 |

### 6. 解除安裝與資料清除

由 Windows「已安裝的應用程式」解除安裝。解除安裝畫面的「刪除應用程式資料」核取方塊決定是否清除資料：

| 選項 | 結果 |
|------|------|
| 未勾選（預設） | 保留設定檔與資料庫 |
| 勾選（或解除安裝程式加 `/DELETEAPPDATA`） | 刪除 `%APPDATA%\AgentInsight\`（設定檔）與 `%LOCALAPPDATA%\AgentInsight\`（SQLite 資料庫） |

- 刪除後無法復原；尚未上報的紀錄會一併遺失，重新安裝須再配發設定檔。
- 更新安裝不會刪除資料。
- 以 `AGENT_INSIGHT_CONFIG`／`AGENT_INSIGHT_DATA_DIR` 指定到其他位置的檔案不在刪除範圍。
- 清除邏輯在 [src-tauri/installer-hooks.nsh](src-tauri/installer-hooks.nsh)。

### 7. 發布前的安裝測試（尚未執行）

在乾淨的測試電腦或虛擬機器確認：

- [ ] 安裝成功，開始功能表可啟動。
- [ ] 無設定檔時停止採集並顯示提示；放入設定檔後正常採集與上報（非 `localhost` 僅允許 HTTPS）。
- [ ] 系統匣圖示、選單與單一執行個體行為正常。
- [ ] 覆蓋安裝新版後資料保留。
- [ ] 解除安裝：未勾選時資料保留；勾選「刪除應用程式資料」後兩個 `AgentInsight` 目錄消失。

### 常見問題

| 現象 | 處理 |
|------|------|
| `failed to remove file ... agent-insight.exe`、存取被拒 | 從系統匣「Quit」正在執行的程式後重試 |
| 下載 NSIS 失敗 | 確認可連到 `github.com`，或複製既有的 `%LOCALAPPDATA%\tauri` 快取 |
| 找不到 `cargo` | `$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"` 或重開終端機 |

## 首次啟動 Ingest Service

Ingest Service 與 AgentMonitorWeb 共用 [docker-compose.yml](../agent-monitor-web/docker-compose.yml)，但掛在 `ingest` profile，平常的 `docker compose up -d` **不會啟動它**。Web 的 `frontend`、`backend` 不需要為此重新部署。首次啟動用 [first-start.ps1](../agent-monitor-web/ingest/first-start.ps1) 一個指令完成。

> 合規簽核完成前，不要讓使用真實紀錄的電腦連到正式或團隊共用的資料庫。

### 1. 前置需求

- PowerShell 7（`pwsh`）、Docker、Python 3。
- `apps/agent-monitor-web/.env` 已存在，且 `db` 容器執行中（`docker compose up -d`）。
- AgentMonitor 的 `public` migration 已套用到 009。
- 正式環境先備份資料庫。

### 2. 執行

```powershell
cd apps/agent-monitor-web
pwsh ingest/first-start.ps1
```

過程中要輸入兩次管理者密碼（至少 12 字元，畫面不顯示）；設定檔已存在時不會詢問。可重複執行。

| 步驟 | 動作 |
|------|------|
| 1/4 | 讀取 `.env` 的 `AMW_INGEST_DB_PASSWORD`；沒有就隨機產生並寫入，少於 12 字元則停止 |
| 2/4 | 在 `db` 容器建立（或更新密碼）最小權限角色 `amw_ingest`：只能查詢與寫入必要的 `public` 資料表，不能刪除、改結構或存取 `web` |
| 3/4 | 配發 Token、產生 `ingest/secrets/provisioned/<電腦名稱>_<帳號>/config.json`；已存在則沿用 |
| 4/4 | 建置並只啟動 `ingest` 容器（`--no-deps`），最多等約 60 秒通過健康檢查 |
| 完成後 | 配發對象是目前電腦與帳號時，複製設定檔到 `%APPDATA%\AgentInsight\config.json`（原有檔案不同時先備份為 `.bak`） |

| 參數 | 預設 | 說明 |
|------|------|------|
| `-HostName` | 本機 DNS 名稱 | 配發對象的電腦名稱（區分大小寫） |
| `-OsUser` | 目前帳號 | 配發對象的 Windows 帳號 |
| `-BaseUrl` | `http://127.0.0.1:<INGEST_PORT 或 9091>` | 寫入設定檔的網址；給其他電腦時須是 HTTPS |
| `-NoInstall` | 不指定 | 只配發，不複製到目前使用者的 `%APPDATA%` |

```powershell
pwsh ingest/first-start.ps1 -HostName <電腦名稱> -OsUser <帳號> -BaseUrl https://ingest.example.internal
```

### 3. 驗證

```powershell
curl.exe http://127.0.0.1:9091/api/ingest/health                                  # {"status":"ok"}
curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:9091/api/ingest/pricing     # 401（未帶 Token）
docker compose --profile ingest ps
```

資料庫角色權限另依[上線檢核清單](../../docs/guides/agent-insight-rollout-checklist.md)第 2 節步驟 4 確認。

### 4. 在本機接上 Agent Insight

在本機以預設參數執行時，腳本已把設定檔複製到 `%APPDATA%\AgentInsight\config.json`。啟動 Agent Insight（已在執行請先從系統匣「Quit」）即可；**啟動後會匯入本機既有的全部對話紀錄並上傳到該資料庫**。不想上傳時請加 `-NoInstall` 執行。

替其他使用者配發時（`-HostName`／`-OsUser` 與本機不同）不會複製，須依〈配發 config.json〉第 5 節交付。備份檔與設定檔同樣含明文 Token，不需要時請刪除。

### 5. 之後的維運

| 目的 | 指令（在 `apps/agent-monitor-web`） |
|------|------|
| `ingest/app/` 有變更後重建 | `docker compose --profile ingest up -d --build --no-deps ingest` |
| 查看日誌 | `docker compose --profile ingest logs -f ingest` |
| 停止接收 | `docker compose --profile ingest stop ingest` |
| 新增使用者 | 見〈配發 config.json〉，不需重啟服務 |

Ingest 只綁 `127.0.0.1`；其他電腦要上傳，須另架 HTTPS 反向代理（檢核清單第 4 節）。

## 配發 config.json

安裝檔**不含** `config.json`，也**沒有預設管理者密碼**。沒有設定檔時程式停止採集，設定頁也打不開。每位使用者需要一份自己的設定檔，由管理者以 [provision.py](../agent-monitor-web/ingest/provision.py) 產生；設定頁只能檢視，不能輸入 Token。

### 1. 前置需求

- Python 3（腳本只用標準函式庫）。
- 在能寫入 Ingest Service 所讀 Token 檔的主機執行：預設 `apps/agent-monitor-web/ingest/secrets/tokens.json`（容器以唯讀方式掛載同一目錄）。在其他電腦產生的 Token，服務端不認得。
- Ingest Service 的正式網址（非本機只允許 `https://`）。部署方式見[上線檢核清單](../../docs/guides/agent-insight-rollout-checklist.md)第 2～4 節。

### 2. 取得使用者的電腦名稱與帳號

Token 綁定（電腦名稱, Windows 帳號），服務端**區分大小寫**完全比對，不符會回 403。擇一取得：

- 使用者安裝後開啟程式，點左下角「User → Profile」（沒有設定檔也能看），照抄「Computer name」「User account」。**建議用此方式。**
- 或在使用者電腦的 PowerShell 執行：

```powershell
[System.Net.Dns]::GetHostName()   # 電腦名稱；不要用 $env:COMPUTERNAME（會轉大寫、最多 15 字元）
$env:USERNAME                     # Windows 帳號
```

### 3. 執行腳本

```powershell
cd apps/agent-monitor-web/ingest

# 單人
python provision.py --base-url https://ingest.example.internal --hostname <電腦名稱> --os-user <帳號>

# 批次：users.csv 第一列為 hostname,osUser，之後每列一人（UTF-8）
python provision.py --base-url https://ingest.example.internal --csv users.csv
```

執行後輸入兩次管理者密碼（至少 12 字元，畫面不顯示）。同一次執行的使用者共用這組密碼。

| 參數 | 預設 | 說明 |
|------|------|------|
| `--base-url` | 必填 | Ingest Service 網址 |
| `--hostname`、`--os-user` | — | 單人配發 |
| `--csv` | — | 批次配發，不可與上一列併用 |
| `--days` | 365 | Token 有效天數 |
| `--tokens` | `secrets/tokens.json` | 服務端 Token 雜湊檔 |
| `--out` | `secrets/provisioned` | 設定檔輸出目錄 |

自動化時可用環境變數 `AGENT_INSIGHT_ADMIN_PW` 提供密碼，用完立即清除；不接受指令列參數：

```powershell
$env:AGENT_INSIGHT_ADMIN_PW = Read-Host -MaskInput '管理者密碼'   # PowerShell 7
python provision.py --base-url https://ingest.example.internal --csv users.csv
Remove-Item Env:AGENT_INSIGHT_ADMIN_PW
```

### 4. 產出內容

`secrets/provisioned/<電腦名稱>_<帳號>/config.json`：

```json
{
  "ingest": { "baseUrl": "https://ingest.example.internal", "apiToken": "<明文 Token>" },
  "admin": { "passwordHash": "scrypt$<salt>$<hash>" },
  "scan": { "intervalMinutes": 10 }
}
```

服務端的 `tokens.json` 只存 Token 雜湊；明文只存在這份設定檔。

### 5. 交付與放置

以安全管道交給使用者，在使用者電腦（以使用者本人身分）執行：

```powershell
New-Item -ItemType Directory -Force "$env:APPDATA\AgentInsight" | Out-Null
Copy-Item <收到的 config.json> "$env:APPDATA\AgentInsight\config.json"
```

接著啟動 Agent Insight；若已在執行，從系統匣「Quit」後重開。完成後刪除管理者端與傳遞過程中的副本。

> **放入設定檔前**，使用者須已完成告知與同意（見[告知暨同意書](../../docs/guides/agent-insight-user-notice.md)）：第一次啟動會匯入並上傳本機既有的全部對話。

### 6. 確認、撤銷與重新配發

- **確認**：畫面上方沒有紅色橫幅；「User → Settings」輸入管理者密碼後，Ingest Service 狀態為「Verified」。
- **撤銷**：刪除 `tokens.json` 中該電腦／帳號的紀錄，不需重啟服務。
- **重新配發**（到期、換電腦、忘記密碼）：撤銷舊紀錄、刪除舊的輸出目錄（腳本不覆蓋既有設定檔）、重新執行腳本並放到使用者電腦。

### 本機試跑（不連正式環境）

以假資料確認流程，在 `apps/agent-insight` 執行。密碼請自行輸入至少 12 字元：

```powershell
$demo = "$env:TEMP\ai-provision-demo"
python ..\agent-monitor-web\ingest\provision.py --base-url http://127.0.0.1:8111 --hostname ([System.Net.Dns]::GetHostName()) --os-user $env:USERNAME --tokens "$demo\tokens.json" --out "$demo\out"
$config = (Get-ChildItem "$demo\out" -Recurse -Filter config.json).FullName
python dev/mock_ingest.py (Get-Content $config | ConvertFrom-Json).ingest.apiToken 8111   # 佔住此視窗
```

另開 PowerShell：

```powershell
$env:AGENT_INSIGHT_CONFIG = (Get-ChildItem "$env:TEMP\ai-provision-demo\out" -Recurse -Filter config.json).FullName
$env:AGENT_INSIGHT_DATA_DIR = "$env:TEMP\ai-provision-demo\data"
& "$env:LOCALAPPDATA\Agent Insight\agent-insight.exe"   # 或 src-tauri\target\release\agent-insight.exe
```

試跑會讀取本機真實的 Agent 紀錄，只寫入上述資料目錄；結束後刪除 `%TEMP%\ai-provision-demo`。執行前先結束正在執行的 Agent Insight（單一執行個體）。

## 資料位置

| 內容 | 位置 | 覆寫用環境變數 |
|------|------|----------------|
| 設定檔 | `%APPDATA%\AgentInsight\config.json` | `AGENT_INSIGHT_CONFIG` |
| 資料庫 | `%LOCALAPPDATA%\AgentInsight\agentinsight.db` | `AGENT_INSIGHT_DATA_DIR` |

## 文件

- [AGENTS.md](AGENTS.md)：AI Agent 工作脈絡與本 App 規範
- [docs/architecture.md](docs/architecture.md)：架構、SQLite schema、Ingest API 契約
- [上線部署與合規檢核清單](../../docs/guides/agent-insight-rollout-checklist.md)
- [根目錄規範](../../AGENTS.md)

## 已知限制

- Gemini CLI、Copilot 解析未以完整真實樣本驗證。
- 任務類別規則未校準；遮罩僅以合成樣本驗證。
- 系統匣選單未經驗證；release 安裝檔已可建置，但未簽章、未做安裝測試；大型對話畫面效能未量測。
- 沒有開機自動啟動與自動更新。

## 開發規範摘要

- 不得修改 `apps/agent-monitor`，兩個 App 的程式不互相引用。
- 寫入本機與上報前都須遮罩；工具執行結果與 thinking 預設不保存，開啟後也只存本機。
- 缺資料不當成 0；估算值與實測值分開標示。
- 能力評估不以用量為依據。

## 修訂紀錄

| 日期 | 版本 | 摘要 |
|------|------|------|
| 2026-12-31 | 0.0.1 | 建立 App 骨架與說明文件 |
| 2026-12-31 | 0.1.0 | 開發版完成：五來源解析、對話紀錄、分類、保存設定、非同步上報 |
| 2026-12-31 | 0.1.0 | 補充開發階段詳細啟動步驟（mock 與完整 Ingest 模式、`tauri dev` 與 debug 執行檔） |
| 2026-12-31 | 0.1.0 | 首次產出 NSIS 安裝檔（未做安裝測試）；補充〈打包安裝檔〉程序 |
| 2026-12-31 | 0.1.0 | 解除安裝可清除本機資料；新增配發腳本與〈配發 config.json〉操作說明 |
| 2027-01-01 | 0.1.0 | 新增〈首次啟動 Ingest Service〉（`first-start.ps1`） |
| 2027-01-01 | 0.1.1 | 使用者介面與提示訊息改為英文；缺價提示改為請管理者在 AgentMonitorWeb 設定單價 |
| 2027-01-01 | 0.1.1 | 同步目錄結構；介面目前不顯示費用，圖表依 Agent 上色（變更尚未提交） |

## 最後同步時間

2027-01-01 21:46
