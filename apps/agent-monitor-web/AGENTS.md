# AGENTS.md — AgentMonitorWeb

本檔為 `apps/agent-monitor-web` 的 AI Agent 工作脈絡。共通原則（輸出語言、Coaching 原則、資安、隱私、稽核、文件規範）見 [根目錄 AGENTS.md](../../AGENTS.md)；本檔只補充本 App 的內容。操作與部署細節見 [README.md](README.md)。

## 定位

AgentMonitor 的 Web 版本，彙整管理所有使用者的 AI Agent 使用情況，並承載 Coaching 分析、Dashboard 與報告。資料來源是各電腦上的 [AgentMonitor](../agent-monitor/AGENTS.md) 寫入 PostgreSQL（`agent_monitor`）的紀錄。

## 協作教練功能定義（L2／L3）

- **AI Collaboration Overview**：整體協作分數，維度包含 Thinking Capability、Problem Solving、Working Efficiency、Agent Collaboration、Tool Utilization、Result Verification、Context Management。
- **Thinking Pattern**：從互動紀錄觀察問題定義、背景建立、問題拆解、探索、邏輯推進、批判思考、決策與需求收斂。
- **Working Pattern**：任務規劃、拆解、執行、迭代、工具運用、結果驗證、完成與返工管理；工作模式分類（如 Explorer → Planner → Executor → Reviewer）。
- **Agent Collaboration**：Agent 選擇策略、Skill 使用（安裝、被提及、真正被呼叫須分開統計）、跨 Agent 分工（Planner／Executor／Reviewer／Evaluator）。
- **User Behavior Profile**：Explorer、Problem Solver、Planner、Executor、Reviewer、Experimenter、Orchestrator 等行為輪廓。
- **AI Improvement Coach**：不只給分數，更提供可執行的改善建議與分階段個人改善計畫（任務規劃 → 執行品質 → Agent 協作）。
- **Behavior Evidence**：每個結論均須有行為證據與信心值，並提供 Observability Coverage。
- **Skill Intelligence**：依行為診斷與任務類別推薦 Skill（不推薦已在使用者）、個人 Skill Roadmap、由 LLM 產生 `SKILL.md` 草稿，經格式驗證與機密／危險指令掃描、人工審核（draft／approved／modified／rejected）後，僅提供下載或複製。**絕不自動寫入或安裝到使用者的 Agent 目錄**。
- **混合式行為偵測與 LLM**：每個 behavior 設定 `detection_mode`——A（`rule`，欄位即事實）、B（`rule_then_llm`，規則篩候選、LLM 確認）、C（`llm`）；LLM 失效或未設定時退回規則並計入 Coverage 缺口。確定性計算（解析、Coverage、效率指標、分數、成熟度）一律用 Python。
- **Behavior Evolution**：以月為單位固化快照並比較成長趨勢（已實作；需累積 ≥2 個月快照才有趨勢，規則版本變更時不可直接比較）。
- **協作總覽 AI 分析**：LLM 對每位使用者協作總覽六張卡片（AI 協作總覽、Thinking、Working、Agent Collaboration、AI Improvement Coach、Behavior Evolution）當時的內容各給一份改善意見；管理員於「分析批次管理」選 LLM 層級（本機／內網或雲端）並以手動全員／指定、隨每日批次、獨立排程觸發；輸入去除姓名與帳號；只存 LLM 產出的意見並永久保留歷史版本；個人模式各卡片標題右側以「分析結果」icon 顯示最新版（需求 `coach-ai-analysis-20261111`）。
- **AI 協作成熟度**：L1 Basic User、L2 Effective User、L3 Advanced User、L4 AI Orchestrator、L5 AI Native Professional。
- **管理者 Dashboard 與三種報告**：Individual Report（個人）、Team Report（團隊）、Organization Report（企業）。

## 行為證據欄位

每個分析結論都應保留可追溯的證據紀錄，欄位至少包含：

| 欄位 | 說明 |
|------|------|
| user_id | 使用者識別（須去識別化或使用代號） |
| agent | 所使用的 Agent（如 Codex、Claude Code、Gemini） |
| session_id／turn_id | Session 與回合識別 |
| evidence_type | 證據類型（如 prompt、tool_call、skill_invocation、test_event、review_event） |
| behavior | 對應的行為（如 result_verification） |
| observation | 觀察描述 |
| confidence | 信心值（0–1） |
| detector | 偵測方式（`rule`／`rule+llm`／`llm`），對應該 behavior 的 `detection_mode` |

證據只存來源參照與簡短觀察（措辭「觀察到…」），不複製對話全文；無來源參照的 LLM 輸出一律丟棄。

## LLM 實作約束

- 目前實作的保守限制：含對話片段的用途（任務分類、行為確認、行為判讀）仍只走本機／內網（程式不允許設為雲端）；協作總覽 AI 分析（`collab_analysis`）的輸入為去識別化的卡片內容，可選本機／內網或雲端。LLM 部署位置、模型與預算仍須經使用者明確決定（目前為「混合」，模型與預算待補）。
- 輸出須通過 JSON schema 驗證；固定溫度並以輸入雜湊快取，確保重跑可重現；所有呼叫寫入稽核（`coach_llm_call`）。
- 敏感用途絕不走雲端；沒有可用 LLM 時，需要語意判讀的行為顯示「資料不足」，不得硬給分。
- 身分不外送、`allow_cloud` 與人工抽樣校準的要求見根目錄「LLM 使用原則」。

## 結構與技術棧

| 路徑 | 說明 |
|------|------|
| `backend/` | Python FastAPI：`app/`（認證、查詢 `queries/`、路由 `routers/`、協作教練 `coach/`）、`migrations/`（`web` schema）、`tests/`（pytest） |
| `frontend/` | Vue 3 + Vite + TypeScript：`src/app/`、`src/shared/`、`tests/`（vitest） |
| `db/` | Docker 資料庫初始化與去識別化示範資料 |
| `scripts/` | 示範資料與瀏覽器端到端驗證 |
| `ingest/` | AgentInsight 上報接收服務（獨立 FastAPI，compose profile `ingest`） |

樣式沿用 AgentMonitor 的 Ynex 風格，文字為繁體中文。

## 開發約束

- **`public` schema（AgentMonitor 資料表）原則上只讀不寫**：查詢走唯讀連線池；網站自己的資料只寫 `web` schema。需要新的 AgentMonitor 欄位時，在 `apps/agent-monitor` 新增 migration。
  僅有的例外（`app/pricing.py`，管理者限定並寫稽核）：對 `model_price`、`model_alias` 新增版本、調整 `retention_setting`、執行 `purge_tool_call_detail()`。擴大此例外須先經使用者同意。
  另一例外（已同意，**開發版完成、尚未部署**）：新增的 Ingest Service 接收 [AgentInsight](../agent-insight/AGENTS.md) 上報並寫入 `public` 資料表。它是獨立的新服務，不修改既有服務；既有查詢仍走唯讀連線池。寫入須遮罩、冪等、經身分驗證，正式環境只收 HTTPS。程式在 `ingest/`，以專用角色 `amw_ingest`（無 DELETE、DDL、`web` 權限）連線；改動時跑 `ingest/tests/run.sh`。
- **指令與工具參數**（`tool_call.input_text`）：只在對話明細顯示（本人與 `admin`；`admin` 檢視他人時寫稽核），不得讀入 `coach/`、LLM 輸入或行為證據。
- **子 Agent 對話**（`session.is_subagent`）不列為任務、不計入行為指標與分數；用量與費用照計。
- **Migration**：於 `backend/migrations/` 新增下一號 `NNN_名稱.sql`，不修改已套用的舊檔，SQL 內不寫 schema 前綴。檔案打包在 backend 映像內，部署須重建映像。不得用 `postgres` 超級使用者直接執行 migration SQL（物件擁有者錯誤會導致權限問題）。建立檔案不等於已套用，須以 `python -m app.migrate status` 確認。
- **資料範圍由後端決定**：一般使用者只能看自己對應的（電腦, 帳號）；傳入 `user`／`hostname`／`osUser` 一律 403，他人資料回 404。新增 API 須維持此規則並補測試。
- **查詢口徑**須與 AgentMonitor 的 TypeScript 查詢一致。
- **分數呈現**：與 Coverage 一起呈現，資料不足顯示「資料不足」而非 0 分；不使用 token、成本、提問次數當能力。能力類資料 Coverage 不得用於扣分。
- **快照與報告不可修改**；規則版本或公式版本不同的月度快照不可直接比較。
- Team／Organization 只顯示彙總，人數低於門檻（預設 3）只顯示人數。
- `AMW_SECRET_KEY` 同時用於產生使用者代號，更換會使既有報告的代號對不上。
- `.env` 不入版控；不得在程式、文件、日誌寫入密碼或金鑰。`amw-images*.tar` 為映像備份，未經確認不得刪除。

## 版本定義

- **格式**：`MAJOR.MINOR.PATCH`。整個 AgentMonitorWeb（`frontend/`、`backend/`、`ingest/`、`web` schema）共用一個產品版號，`ingest/` 不另編號。
- **單一來源**：[VERSION](VERSION)。`frontend/package.json` 的 `version` 與 README 的版本欄位須同步。
- **MAJOR.MINOR**：跟隨 GitHub 版本分支名稱（分支 `v0.2_Web-Session-History` → `0.2`），不自行決定；在 `main` 上發布時，以併入的版本分支為準。
- **PATCH**：每做一次 Repo release 增加 1。MAJOR.MINOR 改變時 PATCH 歸 0。
- **不併入產品版號**：規則版本、公式版本、prompt 版本、`web` migration 編號各自遞增。
- **發布說明**：[RELEASE-NOTES.md](RELEASE-NOTES.md) 以產品版號為標題（不使用 `/repo-update` 的 `vN` 編號），每版附相容性表。

發布步驟：

1. 開發中的變更記在 `RELEASE-NOTES.md` 最上方、標示「未發布」的版號段落。
2. 發布時確認 `VERSION` 的 MAJOR.MINOR 與分支一致、PATCH 為上一次發布版號加 1，並將「未發布」改為發布日期。
3. 通過後端測試，以及前端的 `pnpm typecheck`、`pnpm test`、`pnpm build`。
4. 合併到 `main`，建立 git tag `amw-vX.Y.Z`；映像備份檔命名為 `amw-images-X.Y.Z.tar`。

合併、tag 與推送須經使用者要求才執行。`/api/health` 與畫面頁尾顯示版號尚未實作。

## 指令與驗證

```powershell
# 後端（在 apps\agent-monitor-web\backend）
.venv\Scripts\python -m uvicorn app.main:app_factory --factory --port 8000
.venv\Scripts\python -m pytest          # 整合測試需設定 AMW_DB_USER／AMW_DB_PASSWORD，未設定時略過（不代表通過）

# 前端（在 apps\agent-monitor-web\frontend）
pnpm dev
pnpm typecheck; pnpm test; pnpm build

# Docker（在 apps\agent-monitor-web）
docker compose up -d --build
```

- `docker compose down -v` 會刪除資料卷內所有資料，執行前須經使用者確認。
- 端到端驗證步驟見 `scripts/e2e-browser.mjs`、`scripts/e2e-coach.mjs` 檔頭；本機模擬 LLM 的結果不代表真實模型表現。
- 功能或設定變更後同步更新 [README.md](README.md)。

## 修訂紀錄

| 日期 | 摘要 |
|------|------|
| 2026-12-03 | 由根目錄 `AGENTS.md` 拆分建立 |
| 2026-12-03 | Antigravity 來源、子 Agent 排除、指令顯示規則；`public` 最小寫入例外（需求 `antigravity-source-20261203`） |
| 2026-12-31 | `public` 只讀規則新增 Ingest Service 例外（規劃中） |
| 2026-12-31 | Ingest Service 開發版完成（`ingest/`） |
| 2027-01-01 | 「提問歷史」與「Session 產出」合併為「對話紀錄」（計畫 `session-timeline-20270101`） |
| 2027-01-02 | 新增「版本定義」、`VERSION` 與 `RELEASE-NOTES.md` |
