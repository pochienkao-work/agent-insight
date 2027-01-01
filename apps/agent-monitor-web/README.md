# Agent Monitor Web

彙整管理所有使用者機器上 AI Agent（Claude、Codex、Gemini、Antigravity、Copilot）使用狀況的網站。資料來源是各電腦上的 [AgentMonitor](../agent-monitor/README.md) 寫入 PostgreSQL（`agent_monitor` 資料庫）的紀錄；本網站除管理者維護單價與保存期限外**只讀取**這些資料，另在同一個資料庫的 `web` schema 管理網站自己的使用者與（電腦, 帳號）對應。

- 需求：`.runtime/req-analyst/agent-monitor-web-20261021/spec.md`（v0.6 已定案；原始需求 `docs/specs/web-requirements.md`）
- 開發計畫與各步驟產出、驗收報告：`.runtime/dev-pilot/agent-monitor-web-20261021/`（`plan.md`、`step-00N-output.md`、`summary.md`）
- 版本：**0.2.1**（2027-01-02 發布；版本規則見 [AGENTS.md](AGENTS.md)，發布說明見 [RELEASE-NOTES.md](RELEASE-NOTES.md)）

## 功能

| 對象 | 功能 |
|------|------|
| 一般使用者 | 帳號密碼登入、自行變更密碼；查詢 Agent／專案資料（今日總覽、專案統計、SKILL 與時段、對話紀錄，**不含設定**）；「我的電腦」顯示所屬電腦名稱與帳號。**只能看到自己對應的（電腦, 帳號）的資料** |
| 系統管理者 | 內建帳號 `admin`；查詢所有人的資料（可依使用者、電腦縮小）；**全體統計**（所有數據的跨使用者彙總，並依使用者、電腦、電腦與帳號、Agent、模型拆分）；使用者管理（新增、編輯、停用／啟用、刪除、重設密碼）；電腦與帳號對應管理（一人多組，一組只屬一人，不分大小寫） |

主要規則（皆為規格已確認）：`admin` 首次啟動時**一次性複製** AgentMonitor 管理者密碼的雜湊作為初始密碼，之後兩邊各自獨立；AgentMonitor 從未改過密碼時沿用其程式預設密碼（登入後畫面會提示盡快變更）；`admin` 可在 Web 改密碼但不可刪除或停用；忘記密碼由管理者重設；登入失敗不鎖定。

## Agent Coaching（協作教練）

依規格 `.runtime/req-analyst/agent-coach-20261102/spec.md`（v0.9）與計畫 `.runtime/dev-pilot/agent-coach-20261102/`（11 步，驗收見 `acceptance-matrix.md`、`summary.md`）。分析 AgentMonitor 的互動紀錄，產出個人化的協作行為分析、能力評估、改善建議與 Skill 建議。**協作教練只寫 `web` schema，不寫 AgentMonitor（public）資料表。**

| 頁面 | 對象 | 內容 |
|------|------|------|
| 協作總覽 `/coach` | 本人；管理員（使用者／團隊／全體） | 八大區塊（Collaboration Score、Thinking、Working、Agent Collaboration、Improvement Coach、Behavior Evolution、Evidence Explorer、Observability Coverage）；Behavior Evolution 顯示月度快照趨勢與四個成長問題；個人模式前六張卡片標題右側有「分析結果」icon，顯示 LLM 對該卡片當時內容的改善意見（最新版） |
| 行為證據、改善教練、Skill 智慧 | 本人（管理員可看他人唯讀） | 證據與原始來源、三階段改善計畫與回饋、Skill 建議／草稿／審核／下載（不自動安裝） |
| 報告 `/coach/reports` | 本人；管理員（個人／Team／Organization） | 不可變快照（含內容雜湊）；匯出 JSON／Markdown／列印版 HTML |
| 管理：團隊、分析批次、可行性、規則與 LLM、人工審閱 | 管理員 | 團隊成員（含歷史）、批次與排程、**協作總覽 AI 分析**（選 LLM 層級；手動全員／指定、隨每日批次、獨立排程；歷史版本永久保留，姓名與帳號不外送）、**月度快照與 MVP 指標量測**、資料可行性（含 **Agent × 資料類別採集狀況**）、規則集版本／偵測模式／LLM 設定、語意準確度抽樣審閱 |

重要原則：分數與覆蓋率一起呈現，資料不足就明說「資料不足」而不是 0 分；分數**不使用** token／成本／提問次數當能力；證據在前、結論在後；分數**尚未校準**，不得單獨作為考核；Team／Organization 只顯示彙總，人數低於門檻（預設 3）只顯示人數；模擬資料一律標示「模擬」。

**LLM**：在「規則與 LLM」設定 OpenAI 相容端點（本機優先；敏感用途絕不走雲端，雲端需另行允許）。沒有可用 LLM 時，需要語意判讀的行為顯示「資料不足」，不會硬給分。偵測方式由規則集的 `detection_mode`（A 規則／B 規則後 LLM 確認／C LLM）決定；確定性計算（計數、比率、公式）一律在程式內。

| 環境變數 | 預設 | 說明 |
|----------|------|------|
| `AMW_COACH_SCHEDULER` | `true` | 是否啟動背景排程（每日分析、每月快照）。測試與示範可設 `false` |
| `AMW_COACH_SIMULATED` | `false` | 示範／模擬環境旗標：畫面、報告一律標示「模擬」 |
| `AMW_SECRET_KEY` | — | 同時用來產生使用者代號；**更換會使所有代號改變**，既有報告內的代號將與新代號對不上 |

月度快照：排程在每月自動為「上個月」建立（若該規則版本尚無快照；嘗試過就不自動重試），管理員也可在「分析批次管理」補建。快照不可修改；**規則版本或公式版本不同的快照不可直接比較**，覆蓋率變動 ≥20 個百分點時不把差異當成能力變化。

瀏覽器端到端：`scripts/coach_demo.py`（虛構使用者與模擬資料）＋`scripts/e2e-coach.mjs`（檔頭有準備步驟；使用本機模擬 LLM，**不代表真實模型表現**）。

## Antigravity、Agent 詳細動作與單價維護

- 來源「Antigravity」與「Gemini」（CLI）分開；model／token 欄位語意、桌面程式與 CLI 標示「未驗證」。
- 對話明細顯示工具呼叫時間軸與遮罩後的指令／參數；子 Agent 對話連回主對話。一般使用者只看本人；管理者檢視他人含指令的對話寫稽核 `session_detail_view`。
- 管理者頁「模型單價與保存期限」（`/admin/pricing`，API `/api/admin/pricing`）：單價版本、沒有公開單價模型的單價對應（估算，不併入合計）、指令保存天數。
- 子 Agent 對話不列為協作教練任務；web migration `013` 因此遞增規則版本，新舊月度快照不可直接比較。
- 對 `public` 的寫入僅限：新增 `model_price`／`model_alias` 版本、更新 `retention_setting`、執行 `purge_tool_call_detail()`。需要 AgentMonitor migration 009；既有部署另需執行 `db/grant-antigravity-detail.sql`。未升級或未授權時查詢照常，維護頁顯示原因。
- 到期清除由協作教練排程每小時執行（`AMW_COACH_SCHEDULER=false` 時由 AgentMonitor 掃描清除）。
- 升級步驟見[上線手冊](../../docs/guides/antigravity-upgrade-runbook.md)。

## 結構

| 路徑 | 說明 |
|------|------|
| `backend/` | Python FastAPI：`app/`（設定、連線池、migration、認證、查詢 `queries/`、路由 `routers/`（18 個模組）、協作教練分析 `coach/`（23 個模組，另有 `llm/` 子套件 5 個檔案））、`migrations/`（`web` schema，001–013）、`tests/`（pytest，25 個 `test_*.py`）、`Dockerfile`、`start.bat` |
| `frontend/` | Vue 3 + Vite + TypeScript：`src/app/`（`views/` 21 個畫面、`components/` 17 個元件、`assets/agents/` Agent 圖示、API 用戶端、路由）、`src/shared/`（型別）、`tests/`（vitest，22 個 `*.test.ts`）、`Dockerfile`、`nginx.conf`、`start.bat` |
| `db/` | Docker 資料庫初始化：`initdb/`（`10-schema.sh`、`50-demo-data.sh`、`90-grants.sh`）、`seed-demo-data.sql`（去識別化示範資料）、`grant-antigravity-detail.sql`（既有部署手動授權） |
| `ingest/` | AgentInsight 上報接收服務（獨立 FastAPI）：`app/`、`sql/`（資料庫角色）、`tests/`、`first-start.ps1`、`provision.py`、`issue_token.py`、`Dockerfile`；`secrets/` 不進版控（見「Ingest Service」） |
| `scripts/` | 端到端驗證：`demo_db.py`（建立含假資料的示範資料庫）、`coach_demo.py`（協作教練的虛構使用者與模擬資料）、`e2e-browser.mjs`（真實瀏覽器流程與截圖）、`e2e-coach.mjs`（協作教練流程）、`out-coach/`（教練流程截圖輸出） |
| 根目錄 | `docker-compose.yml`、`start.bat`、`.env.example`（`.env` 不進版控）、`VERSION`、`AGENTS.md`、`RELEASE-NOTES.md`、`amw-images.tar`／`amw-images.20261103.tar`（Docker 映像備份檔）、`am-before-009.dump`（資料庫備份）；備份檔不進版控 |

樣式沿用 AgentMonitor 已落地的 Ynex 風格（紫色主色、卡片、側欄、亮暗色），文字為繁體中文；查詢畫面與圖表元件由 AgentMonitor 渲染層複製調整，後端查詢以 SQL 為準自 TypeScript 移植為 Python（口徑一致，已對照驗證）。

## 前置條件

| 項目 | 備註 |
|------|------|
| Python 3.12 | 開發與驗證使用 3.12.4 |
| Node.js、pnpm | 開發與驗證使用 Node v24.14.0、pnpm 11.5.2 |
| PostgreSQL | 與 AgentMonitor 同一個 `agent_monitor` 資料庫；AgentMonitor 資料庫須已升級到 **migration 006（`006_claude_model_prices`）以上**，否則 `/api/health` 會回報錯誤 |
| 開發用資料庫 | `apps/agent-monitor` 的 `pnpm db:up`（Docker，`127.0.0.1:5433`） |

## 設定與啟動（開發）

1. 後端：
   ```powershell
   cd apps\agent-monitor-web\backend
   python -m venv .venv
   .venv\Scripts\python -m pip install -r requirements-dev.txt
   copy .env.example .env         # 在 backend\ 內建立 .env：填入資料庫帳密與 AMW_SECRET_KEY（不入版控）
   .venv\Scripts\python -m uvicorn app.main:app_factory --factory --port 8000
   ```
2. 前端：
   ```powershell
   cd apps\agent-monitor-web\frontend
   pnpm install
   pnpm dev          # http://localhost:5173，/api 代理到 http://127.0.0.1:8000（可用 AMW_API_TARGET 覆寫）
   ```
3. 用 `admin` 登入（初始密碼規則見上）。

| 環境變數 | 說明 |
|----------|------|
| `AMW_DB_HOST`／`AMW_DB_PORT`／`AMW_DB_NAME` | 預設 `127.0.0.1`／`5433`／`agent_monitor` |
| `AMW_DB_USER`／`AMW_DB_PASSWORD` | **必填**。需要能讀取 AgentMonitor 資料表，並能在 `web` schema 建立與寫入（見「資料庫」） |
| `AMW_SECRET_KEY` | **必填**，至少 32 字元的隨機字串，用於簽署登入權杖；更換會使所有登入失效 |
| `AMW_DEFAULT_TIMEZONE` | 預設 `Asia/Taipei`；前端會傳瀏覽器時區 |
| `AMW_TOKEN_HOURS` | 登入有效小時數，預設 12 |
| `AMW_COOKIE_SECURE` | 經 HTTPS 部署時設 `true`；本機 http 開發為 `false` |
| `AMW_WEB_SCHEMA` | Web 資料表所在的 schema，預設 `web`（測試使用暫時 schema） |
| `AMW_AUTO_MIGRATE` | 預設 `true`：後端啟動時自動套用 `web` schema 的 migration；設 `false` 則須手動執行 `python -m app.migrate apply` |

缺少必要設定、仍為 `change-me` 佔位值或金鑰過短時，後端會在啟動時明確失敗。

## 資料庫

- **唯讀存取 AgentMonitor 資料表**（單價與保存期限維護除外，見上方）：後端有兩個連線池；查詢用的「唯讀池」在連線層強制 `default_transaction_read_only=on`，任何寫入、刪除、`TRUNCATE`、`ALTER` 都會被資料庫拒絕（測試涵蓋 AgentMonitor 的全部 9 張表）。
- **`web` schema**（`backend/migrations/`）：`app_user`（帳號、顯示名稱、密碼雜湊、角色、啟用）與 `user_machine`（使用者的（電腦, 帳號），以 `lower()` 全域唯一）。migration 機制在交易內逐檔套用、失敗整檔回滾、記錄於 `web.schema_migrations`，並以 advisory lock 避免併發。
- **共用（正式）資料庫**：`web` schema 需由有建立 schema 權限的人套用一次——執行 `python -m app.migrate apply`，或讓 `AMW_AUTO_MIGRATE=true` 的後端以有權限的帳號首次啟動。**升級 AgentMonitor 資料庫的 migration 仍由 AgentMonitor 的管理者負責**，Web 不會修改。
- **建議（未實測，部署時請依實際權限設計）**：以**專用資料庫角色**連線，只授予 `public` 內 AgentMonitor 資料表的 `SELECT`，以及 `web` schema 的建立與讀寫，讓「唯讀」除了連線層設定外也有權限層保護；開發時使用的 `cm_admin` 是超級使用者，不具備這層保護。
- 查詢以 `lower(hostname) || '|' || lower(os_user)` 比對（不分大小寫），因此無法使用 AgentMonitor 既有的 `session_identity_idx`；目前資料量沒有影響，資料量很大時請見 `step-005-output.md` 的建議。

## Docker 部署

`docker-compose.yml` 一次部署三個服務：**frontend**（nginx，提供靜態檔並把 `/api` 代理到後端）、**backend**（FastAPI）、**db**（PostgreSQL 17）。

### 前置條件

- 已安裝 Docker（含 Docker Compose v2）。
- 在 repo 內執行：資料庫初始化會唯讀掛載同 repo 的 `apps/agent-monitor/src/main/db/migrations`，所以 `apps/agent-monitor` 目錄必須存在。

### 部署步驟

1. 進入 Web 目錄並建立設定檔：
   ```powershell
   cd apps\agent-monitor-web
   copy .env.example .env
   ```
2. 編輯 `.env`，把 `change-me` 換成實際值（`.env` 已列入 `.gitignore`，不入版控）：

   | 變數 | 說明 |
   |------|------|
   | `POSTGRES_PASSWORD` | PostgreSQL 超級使用者密碼，僅供容器初始化 |
   | `AMW_DB_USER`／`AMW_DB_PASSWORD` | 後端連線用的低權限角色（初始化時自動建立）；預設帳號 `amw_app` |
   | `AMW_SECRET_KEY` | 登入權杖簽署金鑰，至少 32 字元隨機字串；更換會使所有登入失效 |
   | `WEB_PORT`／`DB_PORT` | 網站對外埠（預設 9090）／資料庫埠（預設 5434，只綁 `127.0.0.1`） |
   | `AMW_COOKIE_SECURE` | 純 http 存取維持 `false`；前面加 HTTPS 反向代理後改 `true` |
   | `SEED_DEMO_DATA` | 首次初始化是否載入示範資料；正式環境請設 `false` |

   產生隨機金鑰範例：`python -c "import secrets;print(secrets.token_urlsafe(48))"`。
3. 建置並啟動：
   ```powershell
   docker compose up -d --build
   ```
4. 確認狀態：
   ```powershell
   docker compose ps                       # 三個服務皆應為 running／healthy
   curl http://localhost:9090/api/health   # 應回 {"status":"ok",...,"agentMonitorMigration":6,"webMigrationsPending":[]}
   ```
5. 開啟 `http://localhost:9090`，以 `admin` 登入（初始密碼規則見「主要規則」與「安全注意事項」），登入後立即變更密碼。

### 資料庫初始化

資料庫在**資料卷為空的首次啟動**時自動初始化一次（`db/initdb/`）：

| 順序 | 內容 |
|------|------|
| 10 | 套用 AgentMonitor 的 全部 migration（`public` schema；直接唯讀掛載 `apps/agent-monitor/src/main/db/migrations`，不複製）；建立 Web 專用低權限角色（`AMW_DB_USER`）；套用 Web migration（`web` schema：`app_user`、`user_machine`） |
| 50 | 載入去識別化示範資料 `db/seed-demo-data.sql`（`SEED_DEMO_DATA=true` 時） |
| 90 | 對 `public` 資料表授與 Web 角色讀取權限；另授與單價／單價對應的新增、保存期限更新與到期清除函式（其餘無法改動 `public`） |

`admin` 帳號由後端首次啟動時建立。

### 日常維運

| 目的 | 指令 |
|------|------|
| 查看日誌 | `docker compose logs -f backend`（或 `db`、`frontend`） |
| 停止（保留資料） | `docker compose down` |
| 更新程式後重新部署 | `docker compose up -d --build`（資料卷保留，不會重新初始化） |
| 連入資料庫 | `docker compose exec db psql -U postgres -d agent_monitor` |
| **重新初始化資料庫** | `docker compose down -v` 後再 `up -d --build`（**會刪除資料卷內所有資料**） |

注意：初始化腳本只在資料卷為空時執行；之後修改 `.env` 的 `AMW_DB_PASSWORD`、`SEED_DEMO_DATA` 不會影響既有資料庫（需重新初始化，或自行 `ALTER ROLE`）。AgentMonitor 資料庫的後續 migration 升級仍由 AgentMonitor 管理者負責。

#### 常見問題：backend 啟動失敗（`Error dependency backend failed to start`）

先看 `docker compose logs backend --tail 60`，常見兩種原因：

| 錯誤訊息 | 原因 | 處理（不刪資料） |
|----------|------|------------------|
| `password authentication failed for user "amw_app"` | 資料卷建立後 `.env` 的 `AMW_DB_PASSWORD` 被改過，與資料庫內角色密碼不一致 | 把資料庫密碼同步為 `.env` 的值：`docker compose exec db sh -c 'echo "ALTER ROLE \"$AMW_DB_USER\" PASSWORD '"'"'$AMW_DB_PASSWORD'"'"';" \| psql -U postgres -d agent_monitor'` |
| `permission denied for table ...`（`InsufficientPrivilege`） | `web` schema 內有物件的擁有者是 `postgres`（曾用超級使用者手動套用 migration） | 把資料表擁有者改回 `AMW_DB_USER`（序列會連動）：對 `web` schema 中擁有者為 `postgres` 的資料表執行 `ALTER TABLE web.<表名> OWNER TO amw_app;` |

**手動套用 `web` schema 的 migration 時，請用 `amw_app` 身分（`AMW_DB_USER`），或執行 `python -m app.migrate apply`**（容器內：`docker compose exec backend python -m app.migrate apply`；狀態查詢用 `python -m app.migrate status`）。**不要用 `postgres` 超級使用者直接執行 migration 的 SQL**，否則建立的物件擁有者會是 `postgres`，`amw_app` 無法存取，造成上述權限錯誤。

### 遷移到 Production 主機

把本機驗證過的 stack 部署到正式主機。先決定**資料庫要不要帶過去**：

| 情境 | 做法 |
|------|------|
| 本機只有示範資料（一般情況） | **不要遷移資料**，Production 全新初始化（步驟 1–5），並設 `SEED_DEMO_DATA=false` |
| 本機已有要保留的真實資料（使用者、電腦對應、AgentMonitor 紀錄） | 先完成步驟 1–5，再做「搬移資料庫內容」 |

Production 主機需求：Linux 或 Windows 主機、Docker 與 Compose v2、可連到 Docker Hub（拉取 `postgres:17`、`node`、`python`、`nginx` 基底映像；離線主機見步驟 3 的方式 B）。

**1. 準備部署檔案**

compose 以相對路徑引用 `../agent-monitor/src/main/db/migrations`，所以在 Production 必須保留下列目錄結構（建議直接 clone repo，或只複製這兩個目錄）：

```text
<部署根目錄>/
  agent-monitor/src/main/db/migrations/      # AgentMonitor migration（唯讀掛載）
  agent-monitor-web/                         # 含 docker-compose.yml、backend/、frontend/、db/
```

```bash
# 在本機打包（排除 node_modules、.venv、dist、.env 等）
tar --exclude=node_modules --exclude=.venv --exclude=dist --exclude=__pycache__ \
    --exclude=.pytest_cache --exclude='agent-monitor-web/.env*' --exclude='agent-monitor-web/backend/.env*' \
    -czf amw-deploy.tar.gz agent-monitor/src/main/db/migrations agent-monitor-web
scp amw-deploy.tar.gz <user>@<prod-host>:/opt/
ssh <user>@<prod-host> "mkdir -p /opt/agent-monitor-stack && tar -xzf /opt/amw-deploy.tar.gz -C /opt/agent-monitor-stack"
```

**不要複製本機的 `.env`**：Production 要用全新的密碼與金鑰（見步驟 2）。

**從 Windows 本機出發的注意事項**

- 上方 `tar`／`scp` 範例為 bash 語法。Windows 11 內建 `tar.exe` 與 `scp`，可在 PowerShell 使用，但需寫成單行（或以 `` ` `` 續行），並先 `cd` 到 repo 的 `apps` 目錄再打包：
  ```powershell
  cd C:\Develop\AI\agent-monitor\apps
  tar --exclude=node_modules --exclude=.venv --exclude=dist --exclude=__pycache__ --exclude=.pytest_cache --exclude=agent-monitor-web/.env --exclude=agent-monitor-web/backend/.env -czf amw-deploy.tar.gz agent-monitor/src/main/db/migrations agent-monitor-web
  scp amw-deploy.tar.gz <user>@<prod-host>:/opt/
  ```
  只排除實際的 `.env`，保留 `.env.example`（步驟 2 需要由它複製出 Production 的 `.env`）。
- **換行格式必須是 LF**：`db/initdb/*.sh` 若被 Git（`core.autocrlf=true`）或編輯器轉成 CRLF，Linux 容器內會因 `\r` 而執行失敗。打包前確認：
  ```powershell
  Select-String -Path agent-monitor-web\db\initdb\*.sh -Pattern "`r" -SimpleMatch | Measure-Object   # Count 應為 0
  ```
  建議於 repo 加上 `.gitattributes`：`*.sh text eol=lf`。
- **CPU 架構**：本機 Docker Desktop 建出的是與本機相同架構的 Linux 映像。方式 B（`docker save`／`docker load`）要求 Production 與本機同為 x86_64（amd64）；架構不同請改用方式 A 在主機建置。
- Production 為 Linux 時，部署目錄與 `.env` 請依步驟 2 設 `chmod 600 .env`；Windows 主機則無此步驟。

**2. 在 Production 建立 `.env`**

```bash
cd /opt/agent-monitor-stack/agent-monitor-web
cp .env.example .env
chmod 600 .env
```

| 變數 | Production 設定 |
|------|-----------------|
| `POSTGRES_PASSWORD`、`AMW_DB_PASSWORD` | 重新產生的強隨機密碼（建議 ≥ 24 字元，避免 `#`、`$`、引號等特殊字元） |
| `AMW_SECRET_KEY` | 重新產生：`python3 -c "import secrets;print(secrets.token_urlsafe(48))"` |
| `SEED_DEMO_DATA` | `false` |
| `AMW_COOKIE_SECURE` | 前面有 HTTPS 反向代理時 `true`；暫時只用 http 則維持 `false`（否則無法登入） |
| `WEB_PORT` | 預設 9090；若由反向代理對外，可改成只綁內網並調整 compose 的 `ports` |

**3. 取得映像並啟動**

- 方式 A（Production 可連網，建議）：直接在主機建置。
  ```bash
  docker compose up -d --build
  ```
- 方式 B（Production 離線或不想在主機建置）：在本機建好映像後搬過去。
  ```powershell
  # 本機
  docker compose build
  docker save agent-monitor-web-backend agent-monitor-web-frontend postgres:17 -o amw-images.tar
  scp amw-images.tar <user>@<prod-host>:/opt/
  ```
  ```bash
  # Production
  docker load -i /opt/amw-images.tar
  docker compose up -d --no-build
  ```

**4. 驗證**

```bash
docker compose ps                         # 三個服務皆 running／healthy
curl http://localhost:9090/api/health     # {"status":"ok",...,"agentMonitorMigration":6,"webMigrationsPending":[]}
docker compose logs db | grep "\[init\]"  # 確認初始化各步驟皆已執行
```

**5. 上線前安全檢查**

- 以 `admin` 登入並**立即變更密碼**（初始密碼為 AgentMonitor 預設值或複製其雜湊，見「安全注意事項」）。
- 前面加 HTTPS 反向代理（nginx／Caddy／IIS 等）並設 `AMW_COOKIE_SECURE=true`，改完 `.env` 後 `docker compose up -d` 使其生效。
- 防火牆只開放對外服務埠；資料庫埠 `DB_PORT` 預設只綁 `127.0.0.1`，不要改成對外。
- 登入失敗不鎖定（規格已確認），建議於反向代理或防火牆限制來源。
- 規劃資料庫備份（見下方）與 `restart: unless-stopped` 之外的主機開機自動啟動 Docker。

**搬移資料庫內容（僅在需要保留本機資料時）**

先在**兩邊都已完成步驟 1–4**（Production 已有初始化好的空 stack）的前提下：

```bash
# 本機：匯出（custom 格式，保留擁有者與權限，不含角色密碼）
docker compose exec -T db pg_dump -U postgres -d agent_monitor -Fc > agent_monitor.dump
scp agent_monitor.dump <user>@<prod-host>:/opt/

# Production：停止後端避免寫入，還原後再啟動
docker compose stop backend frontend
docker compose exec -T db pg_restore -U postgres -d agent_monitor --clean --if-exists --exit-on-error < /opt/agent_monitor.dump
docker compose start backend frontend
```

注意：
- 還原會**覆蓋** Production 現有 `public`／`web` 內容，包含 `admin` 與所有使用者的密碼雜湊；還原後使用者以**本機原本的密碼**登入。
- 角色密碼不在 dump 內，Production 的 `amw_app` 仍使用 Production `.env` 的 `AMW_DB_PASSWORD`。
- 更換 `AMW_SECRET_KEY` 只會使既有登入失效，不影響資料。
- 還原後以 `/api/health` 與登入畫面確認；若本機資料含示範資料，請先在資料庫中清除再上線。

**回復與日常備份**

```bash
# 備份（建議排程，並保存到主機以外的位置）
docker compose exec -T db pg_dump -U postgres -d agent_monitor -Fc > agent_monitor-$(date +%Y%m%d).dump
```

重新部署新版本時請依下一節「版本更新與 DB migration」。

### 版本更新與 DB migration（Production）

**原理**

- 初始化腳本（`db/initdb/`）只在資料卷為空時執行一次；**既有 Production 不會重新初始化**，新版的資料庫變更只靠 migration 檔。
- `web` schema 的 migration（`backend/migrations/NNN_*.sql`）由**後端啟動時自動套用**（`AMW_AUTO_MIGRATE` 預設 `true`，compose 未覆寫）：依檔名排序、每檔一個交易（失敗整檔回滾）、記錄於 `web.schema_migrations`、以 advisory lock 避免併發；已套用的版本不會重跑。
- 自動套用是以 `amw_app` 身分連線，所以新建的物件擁有者自然是 `amw_app`。
- **migration 檔是被打包進 backend 映像的**（`backend/Dockerfile` 的 `COPY migrations ./migrations`，容器內路徑 `/srv/backend/migrations/`）。`python -m app.migrate` 與自動套用讀的都是映像內這份，所以**只把新的 `.sql` 複製到主機的 `backend/migrations/` 不會生效，必須重新建置（或載入）backend 映像**；否則 `migrate status` 看不到新的 pending。主機上的 `backend/migrations/` 也請一併更新，與映像保持一致。
- 以下所有 `docker compose ...` 指令都要在 compose 專案目錄（`docker-compose.yml` 所在處，例如 `/opt/agent-monitor-stack/agent-monitor-web`）執行；在別處執行須加 `-f <路徑>/docker-compose.yml`。
- `public` schema（AgentMonitor 資料表）**Web 不會修改**；若新版 Web 需要較新的 AgentMonitor migration，須由 AgentMonitor 管理者先升級，否則 `/api/health` 會回報錯誤。

**更新步驟**

1. **更新前（本機）**：確認新增的 migration 檔編號連續、不修改已發佈的舊檔（已套用的檔案不會重跑，改了也不會生效）；SQL 檔內不寫 schema 前綴（機制會自動 `SET search_path TO web`）；跑過後端測試（見「測試與驗證」）。
2. **備份（Production，必做）**：
   ```bash
   cd /opt/agent-monitor-stack/agent-monitor-web
   docker compose exec -T db pg_dump -U postgres -d agent_monitor -Fc > agent_monitor-$(date +%Y%m%d-%H%M).dump
   ```
   migration 一旦套用，回滾資料庫只能靠還原備份（見下方「回復」）。
3. **預覽待套用的 migration**：把新版程式檔放到 Production 後，先查看會套用哪些：
   ```bash
   docker compose build backend
   docker compose run --rm --no-deps backend python -m app.migrate status   # {'applied': [...], 'pending': ['013_...']}
   ```
4. **部署**（二選一，`.env` 不要被覆蓋）：
   - 可連網：更新程式檔後 `docker compose up -d --build`
   - 離線：本機 `docker compose build` → `docker save agent-monitor-web-backend agent-monitor-web-frontend -o amw-images.tar` → 搬到 Production → `docker load -i amw-images.tar` → `docker compose up -d --no-build`
   
   後端啟動時自動套用 pending migration，完成後才開始服務；前端會等後端 healthy 才啟動。
5. **驗證**：
   ```bash
   docker compose ps                                  # 三個服務皆 healthy
   docker compose logs backend --tail 30              # 無 Traceback
   curl http://localhost:9090/api/health              # "webMigrationsPending":[]
   docker compose exec backend python -m app.migrate status   # pending 應為 []
   ```
   再用瀏覽器登入，操作一次有異動的功能。

**跨多個版本更新（例如 Production 只有 `001_init`，新版有 001～012）**

屬正常情況：後端啟動時會依序補套 002～012，每檔各自一個交易，失敗只回滾該檔，已成功的保留，修正後重新部署會從失敗的那個檔繼續。步驟同上，另請注意：

- 先用 `migrate status` 確認 `applied` 只有 `001_init`、`pending` 為 002～012（須先重建映像，見「原理」）。
- 002～012 只在 `web` schema 新增物件，不更動 `public`（AgentMonitor）。
- 協作教練的「測試／建置事件」類別需要 AgentMonitor 資料庫已升級到 migration 007；較舊時該類別不計算，管理端顯示「尚未升級」，不會報錯。是否升級由 AgentMonitor 管理者決定。
- 新版新增 `.env` 變數 `COACH_LLM_KEY`（協作教練的 AI 分析用）；Production 的 `.env` 需自行補上，未設定時後端仍可啟動，但 AI 分析功能可能無法使用。

**想先手動套用（不等後端啟動，例如大型資料表的 migration 要先看耗時）**

```bash
cd /opt/agent-monitor-stack/agent-monitor-web                 # compose 專案目錄
docker compose build backend                                  # 先建置含新 migration 的映像
docker compose stop backend frontend                          # 避免新舊程式同時存取
docker compose run --rm --no-deps backend python -m app.migrate apply
docker compose up -d --build
```
backend 容器正常運行時也可用 `docker compose exec backend python -m app.migrate apply`；但 backend 若因 migration 失敗一直重啟，`exec` 會連不上，請改用上面的 `run --rm --no-deps`。
手動套用一律用 `python -m app.migrate apply`（以 `amw_app` 連線）；**不要用 `postgres` 超級使用者執行 migration 的 SQL**（見上方「常見問題」）。若要設 `AMW_AUTO_MIGRATE=false` 改由人工控制，須在 `.env` 加入該變數並在 `docker-compose.yml` 的 backend `environment` 傳入。

**失敗與回復**

| 狀況 | 處理 |
|------|------|
| migration 失敗 | 該檔在交易內整檔回滾，不會留下半套結構，且不會記入 `schema_migrations`；後端會持續重啟。看 `docker compose logs backend` 的 SQL 錯誤，修正 migration 檔後重新部署（尚未套用成功的檔案可以修改）。 |
| 新版有問題需退回 | 先 `docker compose down`（**不加 `-v`**）→ 還原部署前備份：`docker compose up -d db`，再 `docker compose exec -T db pg_restore -U postgres -d agent_monitor --clean --if-exists --exit-on-error < agent_monitor-<時間>.dump` → 換回舊版程式檔／映像後 `docker compose up -d --build`。只退程式碼而不退資料庫，舊版可能無法與新結構共存。 |
| 啟動時 `password authentication failed` 或 `permission denied` | 見上方「常見問題：backend 啟動失敗」。 |

## Ingest Service（接收 AgentInsight 上報）

`ingest/` 是獨立的 FastAPI 服務，接收 [AgentInsight](../agent-insight/README.md) 的上報並寫入 `public` 資料表；不修改既有 backend，Web 仍只讀取這些資料。**開發版完成，正式環境尚未部署。**

| 端點 | 說明 | 驗證 |
|------|------|------|
| `GET /api/ingest/health` | 健康檢查 | 無 |
| `POST /api/ingest/batch` | 冪等寫入；拒絕未知與本機專用欄位 | Bearer Token |
| `GET /api/ingest/pricing` | 唯讀單價、模型對應、保存期限 | Bearer Token |

| 環境變數 | 預設 | 說明 |
|----------|------|------|
| `AMW_INGEST_DB_PASSWORD` | 無（必填） | `amw_ingest` 角色密碼 |
| `AMW_INGEST_DB_HOST`／`_PORT`／`_NAME`／`_USER` | `127.0.0.1`／`5432`／`agent_monitor`／`amw_ingest` | compose 內已設定 |
| `INGEST_TOKENS_FILE` | `/run/ingest/tokens.json` | Token 雜湊清單 |
| `INGEST_PORT` | `9091` | compose 對外埠，只綁 `127.0.0.1` |

部署（預設的 `docker compose up` 不會啟動它）：

1. 由資料庫管理者手動套用最小權限角色 `ingest/sql/create_ingest_role.sql`（**不會自動套用**；需 `public` migration 009）。
2. `python ingest/issue_token.py --tokens ingest/secrets/tokens.json --hostname <電腦> --os-user <帳號>` 配發 Token（`ingest/secrets/` 不進版控）。
3. `docker compose --profile ingest up -d --build ingest`，前面加 HTTPS 反向代理。

另有兩支輔助腳本：`pwsh ingest/first-start.ps1` 供首次啟動（可重複執行；依序產生密碼、建立角色、配發 Token、啟動容器與健康檢查；前提為 db 容器已執行、`public` migration 已到 009、主機有 Python 3）；`ingest/provision.py` 一次完成 Token 配發與 `config.json` 產生（支援 CSV 批次；產出含明文 Token，交付後應刪除本機副本）。

完整步驟、反向代理設定與合規簽核見[上線檢核清單](../../docs/guides/agent-insight-rollout-checklist.md)。測試：在 `ingest/` 執行 `bash tests/run.sh`（需 Docker 與 `requirements-dev.txt`）。

## 測試與驗證

```powershell
# 後端（整合測試需要 PostgreSQL；會自動建立／刪除暫時資料庫與暫時 schema，不碰真實資料）
cd apps\agent-monitor-web\backend
$env:AMW_DB_USER='...'; $env:AMW_DB_PASSWORD='...'   # 未設定時整合測試自動略過
.venv\Scripts\python -m pytest

# 前端
cd apps\agent-monitor-web\frontend
pnpm typecheck; pnpm test; pnpm build
```

端到端（真實瀏覽器）：見 `scripts/e2e-browser.mjs` 檔頭的步驟。

目前測試檔：後端 `backend/tests/` 25 個 `test_*.py`、前端 `frontend/tests/` 22 個 `*.test.ts`（以檔案數計，未重新執行）。

驗證結果（2026-10-21，詳見 `summary.md`）：後端 pytest 103 項、前端 vitest 89 項、`vue-tsc` 與 `vite build` 通過；真實瀏覽器（Edge）對真實前後端的流程 41 項通過；查詢結果與 AgentMonitor 的 TypeScript 查詢在真實資料上逐欄位比對 0 差異。

## 對話紀錄

`/conversations` 合併原「提問歷史」與「Session 產出」；舊網址 `/history`、`/outputs` 會自動導向，`?session=` 保留。

- 左欄依專案列出 Session；可依時間範圍、專案、Agent 篩選，並搜尋標題、提問與 AI 回應。
- 右欄依時間順序以「回合」呈現提問、AI 回應與工具呼叫（預設收合），並列出每回合與整個 Session 變更的檔案。
- **無法完整還原**：中央資料庫不保存工具執行結果與 Agent 思考內容；同一則回應內固定先顯示文字再顯示工具呼叫；變更檔案由工具呼叫推算。

## API 概覽

所有 API 在 `/api` 下，回應一律 `Cache-Control: no-store`，登入以 HttpOnly cookie 維持。

| 路徑 | 說明 | 權限 |
|------|------|------|
| `GET /health` | 連線池、AgentMonitor 版本與 `web` migration 狀態 | 公開 |
| `POST /auth/login`、`POST /auth/logout`、`GET /auth/me`、`POST /auth/password` | 登入、登出、目前使用者（含所屬電腦、`defaultPassword`）、自行改密碼 | 登入 |
| `GET /data/overview`、`/data/stats/{tokens,projects,skills,hourly}`、`/data/sessions`（`q` 搜尋標題與內容）、`/data/search`、`/data/sessions/{id}`（及 `/outputs`） | 資料查詢（範圍由後端依登入者決定） | 登入 |
| `/admin/users`…、`/admin/machines/{id}`、`/admin/known-machines` | 使用者與對應管理 | 管理者 |
| `GET /admin/stats/summary` | 全體統計 | 管理者 |
| `/coach/me｜subjects/{id}/{dashboard,evidence,recommendations,plan,skills/*,trends}`、`/coach/me/reports`、`/coach/reports/{id}[/export]`、`/coach/env` | Agent Coaching：本人或管理員（他人 403／404，皆稽核）；計畫、回饋、Skill 草稿只有本人可改 | 登入 |
| `/admin/coach/{teams,runs,schedule,rule-sets,llm,feasibility,review,dashboard,reports,snapshots,kpi,…}` | 團隊、批次、規則與 LLM、可行性、審閱、Team／Organization 彙總、月度快照、MVP 指標量測 | 管理者 |

查詢參數：`range`（`today`／`7d`／`30d`／`all`）、`source`（Agent）、`tz`；管理者另可用 `user`（Web 使用者 id）、`hostname`、`osUser` 縮小範圍。**一般使用者傳入 `user`／`hostname`／`osUser` 一律 403**。

## 安全注意事項

- **預設管理者密碼**：AgentMonitor 未改過管理者密碼時，`admin` 初始密碼就是 AgentMonitor 的程式預設值（規格已接受）。請在第一次登入後立即變更（畫面會顯示提示橫幅）；部署前建議先到 AgentMonitor 設定自己的管理者密碼再啟動 Web。預設值只存在於 `backend/app/security.py` 一處（附來源註解），不寫入文件與日誌。
- **不鎖定登入失敗**（規格已確認）：建議在反向代理或防火牆層面限制來源，並使用足夠強的密碼。
- 經 HTTPS 部署時務必設 `AMW_COOKIE_SECURE=true`；`AMW_SECRET_KEY` 請使用隨機長字串並妥善保管。
- 共用資料庫內的對話內容在 AgentMonitor 寫入前已遮罩；本網站直接顯示資料庫內容，不另行還原或再遮罩（管理者與一般使用者顯示範圍相同，見 spec 待釐清）。
- 一般使用者看不到的資料（他人的 session）一律回 404，與「不存在」無從區分，避免洩漏存在與否。
- 密碼只以 `scrypt` 雜湊儲存（格式與 AgentMonitor 相同）；回應、日誌與畫面不含雜湊或密碼。

## 已知限制與待辦

- 不含設定功能（規格排除）、主管／部門角色（規格排除，列為未來擴充）、新增其他管理者、操作稽核紀錄、正式環境部署包與 HTTPS 終結。
- 窄螢幕／手機版未特別處理。
- 尚未對「已變更過密碼的真實 AgentMonitor 共用庫」實測 `admin` 雜湊複製（以注入的假雜湊測試覆蓋）；尚未在真實的多使用者共用庫上實測。
- 未做壓力與大資料量效能測試。

## 修訂紀錄

| 版本 | 日期 | 摘要 |
|------|------|------|
| 0.2.1 | 2027-01-01 | 「提問歷史」與「Session 產出」合併為「對話紀錄」；`/data/sessions` 新增 `q`（計畫 `session-timeline-20270101`；無 DB 變更） |
| 0.2.1 | 2026-12-31 | 新增 `ingest/` 服務與 compose `ingest` profile（計畫 `agent-insight-20261231`）；`amw_ingest` 只在一次性開發庫套用，正式庫尚未套用 |
| 0.2.1 | 2026-12-03 | Antigravity 來源、Agent 詳細動作、單價與保存期限維護（需求 `antigravity-source-20261203`；web migration 013，套用到開發庫 `127.0.0.1:5433`，`5434` 與正式環境尚未套用） |
| 0.2.0 | 2026-11-02 | 新增 Agent Coaching（計畫 `agent-coach-20261102`，11 步；migration 002～010）。migration 002～010 已套用到開發庫 `127.0.0.1:5434/agent_monitor` |
| 0.1.0 | 2026-10-21 | 首版：認證與使用者／對應管理、查詢（個人與全體）、全體統計、前端；依 spec `agent-monitor-web-20261021` v0.6 實作，計畫 `agent-monitor-web-20261021`（9 步） |

## 資料類別 Coverage（migration 011）

分析批次除了「行為」Coverage（`coach_coverage`），也會寫入 Agent × **資料類別** Coverage（`coach_data_coverage`）：用量、回應文字、Tool Call、檔案路徑、Skill、測試／建置事件。

- **完整度類**（用量、回應文字）：每個 session 理應都有，比例偏低標「資料不足」。
- **能力類**（Tool Call、檔案路徑、Skill、測試／建置事件）：視使用情境才會出現。只回報「來源不支援／本期有觀察到／本期未觀察到」，**不標資料不足、不用來扣分**。
- 測試／建置事件需要 AgentMonitor 資料庫已套用 migration 007；較舊的資料庫該類別不計算（不寫入任何列），管理端矩陣標「尚未升級」，不會誤顯示為「未觀察到」。
- 個人 Dashboard 的 Observability Coverage 區塊與管理端「資料可行性」頁都會顯示。評分（`scoring.py`）不讀此表，分數不受影響。
- 測試：後端整合測試需要 PostgreSQL（`AMW_DB_USER`／`AMW_DB_PASSWORD`／`AMW_DB_HOST`／`AMW_DB_PORT`）；未設定時會略過（pytest 顯示 skipped，不代表通過）。

## 最後同步時間

2027-01-02 00:53（由 `/repo-update update agent-monitor-web` 同步）

