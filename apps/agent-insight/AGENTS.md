# AGENTS.md — AgentInsight

本檔為 `apps/agent-insight` 的 AI Agent 工作脈絡，補充[根目錄 AGENTS.md](../../AGENTS.md)，不取代；兩者衝突時停下並回報。操作說明見 [README.md](README.md)，設計見 [docs/architecture.md](docs/architecture.md)。
**Output Language Requirement**：AgentInsight 的使用者介面文字一律使用英文；原始碼註解、開發文件，以及 AI Agent 給開發者的回覆與根目錄相同，使用繁體中文。寫入資料庫或上報的資料值（遮罩標記、子 Agent 名稱）維持中文，以與 AgentMonitor 一致。

## 產品概述

- **名稱與定位**：AgentInsight，以 Rust 重寫的 AI Agent 桌面監控程式，功能涵蓋 AgentMonitor，並以「專案 → 對話」呈現完整互動紀錄。
- **目標**：
  - 功能涵蓋 [AgentMonitor](../agent-monitor/AGENTS.md)（各 Agent 來源解析、用量與費用、SKILL 與工具統計、隱私遮罩、系統匣常駐）。
  - 合併「提問歷史」與「Session 產出」：以 Session 提問為主軸加上 Agent 回覆。
  - 以專案分類對話，並區分對話的任務類別。
  - 資料存本機 SQLite，以非同步 HTTP/HTTPS 上報 [AgentMonitorWeb](../agent-monitor-web/AGENTS.md) 的 Ingest Service。
- **主要使用者**：在 Windows 使用 AI Agent 的個人使用者；管理功能供授權的管理者使用。
- **做**：本機採集、查詢、分類、上報。
- **不做**：Coaching 分析、分數與報告（由 AgentMonitorWeb 承載）；直連 PostgreSQL；模型單價維護；修改 `apps/agent-monitor` 的任何程式。

## 現況

| 項目 | 狀態 |
|------|------|
| 整體 | 開發版完成（階段 1～5），尚未上線 |
| Ingest Service（`apps/agent-monitor-web/ingest/`） | 開發版完成；正式庫未建立 `amw_ingest` |
| release 安裝檔 | 可建置（程序見 README.md〈打包安裝檔〉），未簽章、未做安裝測試 |
| 合規簽核 | 未完成，見[上線檢核清單](../../docs/guides/agent-insight-rollout-checklist.md) |

## 技術棧

| 層級 | 技術 |
|------|------|
| 桌面主程序 | Rust + Tauri 2（系統匣、掃描、解析、遮罩、上報） |
| 前端 | Vue 3、vue-router、Vite、TypeScript；Layout 與 AgentMonitor 相同 |
| 本機資料庫 | SQLite（`rusqlite` bundled、WAL、FTS5 trigram） |
| 上報 | `reqwest`，獨立背景執行緒 |
| 接收端 | Python FastAPI + psycopg，寫入 `public` 資料表 |

## 目錄結構

```
apps/agent-insight/
├─ src/          # Vue 3 介面
├─ src-tauri/    # Rust 主程序（src/、migrations/、tests/、examples/reconcile.rs）
├─ tests/        # vitest
├─ dev/          # 驗收腳本（閘門、UI、上報端到端、並存、與 AgentMonitor 對帳）
└─ docs/         # 架構文件
```

## 功能規格重點

### 對話紀錄（合併畫面）

- 每個 Session 依時間順序呈現：使用者提問、Agent 回覆、工具呼叫（名稱與參數）、變更檔案清單。
- 工具執行結果與 Agent thinking 依「保存設定」決定是否呈現。
- 子 Agent 對話標示為 `sidechain`，不計入提問數。

### 保存設定（管理功能，需管理者密碼）

| 設定項目 | 預設 | 說明 |
|----------|------|------|
| 保存工具執行結果 | 關閉 | 開啟時須確認風險說明 |
| 保存 Agent thinking | 關閉 | 來源未提供時顯示「無資料」，不得當成沒有思考 |

- 寫入前一律遮罩、單筆上限 10,000 字元（截斷並標示）、保存 180 天。
- **僅存本機，不上報**。
- 僅限本人與授權管理者檢視；不得作為 LLM 輸入或行為證據。
- 只影響啟用後的紀錄，不回補；關閉後停止保存新資料。

### 初次匯入與歷史指令參數（已定案，與 AgentMonitor 不同）

- 第一次啟動即全量匯入本機既有對話文字、用量、工具名稱與檔案變更，不建基準線。
- 180 天內的歷史 `tool_call.input_text` 一併收集（移除內容 → 遮罩 → 限長 2,000 字元）；超過 180 天者不收。
- 上報後，資料庫中 AgentMonitor 未回補的空欄位會被補上。此項列入上線前合規簽核。

### 專案與任務類別

- 類別沿用 AgentMonitorWeb 的 9 類；新增或修改類別須兩邊同步。
- 本機規則判定（不使用 LLM），記錄信心值與判定方式，未能判定為「未分類」；手動修正鎖定，重新掃描不覆蓋。
- 僅存本機，不上報。規則未經人工抽樣校準（`uncalibrated`），不得用於能力判斷。

### 單價（已定案）

- **不提供本機單價維護**。由 `GET /api/ingest/pricing` 唯讀同步單價、模型對應與保存期限到本機快取（每小時、啟動與換設定時）。
- 缺單價顯示「—」；以模型對應推算者標示「估算」，不併入合計。

### 上報與 Ingest Service

- 非同步、不阻塞掃描與介面；離線時以 `outbox` 保留並指數退避重試。
- 識別鍵沿用 AgentMonitor（`session_id`、`session_id` + `external_id`、`tool_use_id`、專案的 `hostname`／`os_user`／`source`／`folder_key`），兩 App 並存不重複計算。
- 非 localhost 只允許 HTTPS；Token 綁定（電腦, 帳號），明文不寫入日誌、資料庫、介面或版控。
- 啟動閘門：未配置、Token 無效、未曾驗證成功時停止採集；曾驗證成功但暫時斷線時照常採集。
- 契約與狀態碼見 [docs/architecture.md](docs/architecture.md)。

## 開發約束

- **不得修改 `apps/agent-monitor` 的任何檔案**；兩個 App 的程式不得互相引用。
- 解析口徑須與 AgentMonitor 一致（含檔案處理順序，專案顯示路徑取決於它）；改動後跑 `dev/reconcile/run.sh <目錄> all`。
- 須能與 AgentMonitor 並存於同一台電腦。
- 缺資料不當成 0；估算值與實測值分開標示。
- 寫入本機與上報前都須遮罩。
- 上報內容只能由 `public` 相容欄位組出；不得讀取 `tool_result`、`thinking`、任務類別。
- 新增或修改 Agent 來源時，欄位格式先以真實紀錄確認；無樣本者標示「未驗證」。
- SQLite schema 以遞增編號的 migration 管理，不修改已套用的舊檔。
- 真實紀錄的快照只放暫存目錄，用完刪除；輸出只含統計。

## 指令與驗證

```powershell
pnpm install
pnpm typecheck; pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
pnpm tauri build --debug --no-bundle   # 端到端腳本前必跑
pnpm dist                              # NSIS 安裝檔（未做安裝測試）
```

- `cargo test`／`cargo build` 會以開發模式重建執行檔（沒有內嵌前端），跑下列腳本前要重新 `pnpm tauri build`。
- 腳本（Git Bash，參數為暫存目錄）：`dev/smoke_gate.sh`、`dev/ui_check.sh`、`dev/coexist.sh`、`dev/e2e_upload.sh`、`dev/reconcile/run.sh`、`dev/reconcile/dual.sh`；後兩者與 e2e 需要 Docker。
- Ingest 測試：在 `apps/agent-monitor-web/ingest` 執行 `bash tests/run.sh`（需 Docker 與 `requirements-dev.txt`）。
- 無法驗證的項目列為驗證缺口，不算通過。

## 已知偏離

| 偏離 | 適用條件 | 重新檢討時機 |
|------|----------|--------------|
| 可保存工具執行結果（根目錄原規定不保存） | 僅 AgentInsight，使用者主動開啟時 | 上線前由資安、法務或人資確認 |
| 匯入 180 天內歷史指令參數（AgentMonitor 不回補） | 初次匯入 | 同上 |
| 本機一律遮罩（AgentMonitor 只遮共用庫）；並存時資料庫以先寫入者為準 | 並存 | 有需求時 |

## 待確認事項

- [ ] 合規簽核、正式環境部署、安裝檔測試（見上線檢核清單）。
- [ ] 系統匣選單人工驗證。
- [ ] Gemini CLI、Copilot 欄位以真實紀錄確認（目前未驗證）。
- [ ] 任務類別規則與遮罩的真實資料抽樣。
- [ ] 歷史資料搬移範圍：目前僅由本機紀錄重新匯入，不搬移既有資料庫內容。

## 修訂紀錄

| 日期 | 摘要 |
|------|------|
| 2026-12-31 | 建立 App 文件 |
| 2026-12-31 | 開發版完成（計畫 `agent-insight-20261231`）：補指令與驗證、更新現況；明定 180 天歷史 `input_text` 匯入；取消本機單價維護，改由 Ingest 唯讀同步；保存內容僅存本機 |
| 2027-01-01 | 使用者介面文字改為英文 |
