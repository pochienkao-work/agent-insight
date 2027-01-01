# Agent Insight

**Agent Coaching Platform（AI 協作教練平台）**：由 Agent Monitor 平台升級而來，目標是從「AI 使用監控」進化為「企業 AI 人才與工作能力發展平台」。

| 層次 | 產品能力 | 回答的問題 |
|------|----------|------------|
| L1 | AI Usage Intelligence | 使用者用了多少 AI？ |
| L2 | AI Behavior Intelligence | 使用者如何運用 AI 工作？ |
| L3 | AI Capability Intelligence | 使用者是否越來越善於運用 AI？ |

分析對象涵蓋商用 AI 服務（ChatGPT、Claude、Gemini、Copilot 等）、企業自行開發的 AI Agent，以及內嵌於各系統的隱性 Agent。

## 目前 Repo 狀態

> 本 Repo 包含 AgentInsight、AgentMonitor、AgentMonitorWeb 三個應用程式的原始碼。`AGENTS.md` 提及的 `apps/ynex`（Web 樣式範例）不在本 Repo。

## 應用程式組成

| 名稱 | 路徑 | 版本 | 說明 | 技術 |
|------|------|------|------|------|
| AgentMonitor | [apps/agent-monitor](apps/agent-monitor/README.md) | 0.2.4 | Windows 常駐程式，採集 AI Agent 使用與行為資料 | Electron、Vue 3、PostgreSQL |
| AgentMonitorWeb | [apps/agent-monitor-web](apps/agent-monitor-web/README.md) | 0.1.0（frontend） | 彙整所有使用者的使用情況，承載 Coaching 分析、Dashboard 與報告 | Vue 3 + Vite、FastAPI、PostgreSQL |
| AgentInsight | [apps/agent-insight](apps/agent-insight/README.md) | 0.1.1 | 以 Rust 重寫的桌面監控程式，本機儲存並上報 Ingest Service；開發版，尚未上線 | Rust（Tauri）、Vue、SQLite |

## 目錄結構

| 路徑 | 內容 |
|------|------|
| [AGENTS.md](AGENTS.md) | AI Agent 的工作規範：產品定位、術語、Coaching 原則、稽核與文件規範 |
| [docs/plan/](docs/plan/) | 開發計畫、落差報告與報告範例 |
| [docs/guides/](docs/guides/) | 使用、管理、部署、資料庫與上線合規文件 |
| [docs/commands/](docs/commands/) | PostgreSQL schema、模型單價與帳號授權 SQL |
| [docs/requirements/](docs/requirements/) | Web 需求與待辦事項 |
| [docs/refs/](docs/refs/) | AI Agent 治理等參考資料 |
| [docs/summary/](docs/summary/) | 方法論摘要 |
| [docs/decks/](docs/decks/) | 簡報與講稿 |
| [docs/design/](docs/design/) | 設計圖 |
| `.agent/`、`.agents/`、`.claude/`、`.xyber/` | 各 AI Agent 工具的設定與共用 SKILL |

## 已建置 SKILL 一覽

共 29 項，內容以 [.claude/skills/](.claude/skills/) 為例（`.agent`、`.agents`、`.xyber` 下相同）。

| SKILL | 用途 |
|-------|------|
| `ag-12factors` | 依 12-factor-agents 原則檢查 Agent App |
| `ag-architect` | LLM Agent 架構與多 Agent 編排 |
| `ag-planer` | 對話審計、決策軌跡與知識萃取 |
| `app-creator` | 在 `apps/` 建立新 App 與其說明文件 |
| `app-fork` | 複製 App 成獨立新版本並改名 |
| `brainstorm` | 發想並收斂出具體開發目標 |
| `cloud-developer` | 實作雲端與外部服務整合 |
| `cloud-expert` | 雲端平台架構 |
| `code-reviewer` | 獨立程式碼審查 |
| `copywriter` | 品牌定位與行銷文案 |
| `corp-cxo` | 以企業經營者與用戶觀點批判系統 |
| `debugger` | 除錯：找根因、修復、驗證與報告 |
| `dev-pilot` | 開發計畫的規劃與執行 |
| `griller` | 反覆提問釐清模糊需求 |
| `llm-developer` | 實作 LLM 功能 |
| `llm-expert` | LLM 架構與製造業營運知識 |
| `medical-sw-expert` | 醫療軟體法規與臨床流程 |
| `my-openspec-expert` | OpenSpec 變更管理流程 |
| `plan-pilot` | 企業工作流程與工作計畫書 |
| `ppt-generator` | 產生圖片式 PPT／PPTX 簡報 |
| `qc-qa` | 軟體品質管控與驗收 |
| `refactor` | 行為等價的程式碼重構 |
| `repo-update` | 同步 Repo 現況文件與 Release Notes |
| `req-analyst` | 需求分析與規格書 |
| `spec-reverse` | 由原始碼反推規格文件 |
| `sw-developer` | 實作與修改正式程式碼 |
| `sw-expert` | 全端軟體架構與開發 |
| `sw-prod-expert` | 企業軟體產品規劃 |
| `sw-proj-expert` | 軟體專案管理與計畫書 |

## 從哪裡開始讀

| 您想了解 | 文件 |
|----------|------|
| 平台目標與範圍（範圍與分期以此為準） | [AGENT-COACH-DEV-PLAN.md](docs/plan/AGENT-COACH-DEV-PLAN.md) |
| 方法論重點 | [README_AGENT-METHOD-SUMMARY.md](docs/summary/README_AGENT-METHOD-SUMMARY.md)、完整版 [README_AGENT-METHOD.md](docs/guides/README_AGENT-METHOD.md) |
| 一般使用者操作 | [README_USER-GUIDE.md](docs/guides/README_USER-GUIDE.md) |
| 管理員操作 | [README_ADMIN-GUIDE.md](docs/guides/README_ADMIN-GUIDE.md) |
| 資料庫建置 | [README_DB.md](docs/guides/README_DB.md) |
| 建置與部署 | [README_DEPLOY.md](docs/guides/README_DEPLOY.md) |
| AgentInsight 上線合規 | [檢核清單](docs/guides/agent-insight-rollout-checklist.md)、[簽核說明](docs/guides/agent-insight-signoff.md)、[告知暨同意書](docs/guides/agent-insight-user-notice.md) |

## 相關文件

- [AGENTS.md](AGENTS.md)：AI Agent 工作規範
- [.runtime/repo-update/repo-update.md](.runtime/repo-update/repo-update.md)：Repo 現況差異紀錄（本機檔案，不納入版控）

## 使用限制與資料保護

- 協作分數與成熟度為**暫行指標（`uncalibrated`）**，**不得單獨作為考核、懲處或績效排名的依據**。
- **能力不等於用量**；**資料沒有記錄，不代表使用者沒有做**。每份報告須附資料完整度（Observability Coverage）。
- 文件中的分數、比例與範例多為**模擬資料**，不是真實評級。
- 不得提交 API Key、Token、密碼或含個資的原始對話；範例一律使用假資料或去識別化資料。
- 姓名、帳號、電腦名稱等可識別身分的資訊不得送往雲端 LLM。

## 修訂紀錄

| 日期 | 摘要 |
|------|------|
| 2027-01-01 | 建立 Repo 基本資訊 |
| 2027-01-01 | 依現況修正應用程式清單（三個 App 皆在本 Repo），新增 SKILL 一覽與相關文件 |

## 最後同步時間

2027-01-01 21:43
