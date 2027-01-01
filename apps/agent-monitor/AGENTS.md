# AGENTS.md — AgentMonitor

本檔為 `apps/agent-monitor` 的 AI Agent 工作脈絡。共通原則（輸出語言、Coaching 原則、資安、隱私、稽核、文件規範）見 [根目錄 AGENTS.md](../../AGENTS.md)；本檔只補充本 App 的內容。操作、封裝與已知限制見 [README.md](README.md)。

## 定位

Windows 常駐程式，監控使用者使用 Claude、Codex、Gemini、Copilot 等 AI Agent 的情況（L1 AI Usage Intelligence），同時是 Coaching 所需行為資料（Session、Tool Calling、任務完成事件等）的主要採集端。分析、Dashboard 與報告由 [AgentMonitorWeb](../agent-monitor-web/AGENTS.md) 承載。

## 結構與技術棧

技術棧：Electron、Vue 3、vue-router、PostgreSQL（`pg`）、electron-vite、vitest、pnpm。

| 路徑 | 角色 |
|------|------|
| `src/main/` | Electron 主程序：`db/`（連線與 migration）、`scan/`、`sources/`（各 Agent 解析）、`ingest/`、`queries/`、`privacy/`（遮罩）、`migration/`（歷史資料遷移）、`diagnostics/` |
| `src/preload/`、`src/renderer/`、`src/shared/` | 橋接、Vue 3 介面、共用型別與常數 |
| `tests/`、`scripts/` | vitest 測試、端到端驗證與封裝腳本 |
| `out/`、`release/` | 建置產物，不要手動修改 |

## 開發約束

- **Migration**：在 `src/main/db/migrations/` 新增下一號 `NNN_名稱.sql`，不修改已套用的舊檔。建立檔案不等於已套用，須實際執行並以 `schema_migrations` 與表結構確認；共用資料庫由管理者升級。
- **影響 AgentMonitorWeb**：Web 讀取本 App 的資料表，且其 Docker 初始化直接掛載 `src/main/db/migrations`。變更 schema、欄位語意、查詢口徑或移動目錄時，須同步檢查 Web。
- **新增或修改 Agent 來源**：欄位格式先用真實紀錄確認；沒有樣本的部分在檔頭與 README 標示「未驗證」。登錄位置見 README「常見修改的位置」。
- **缺資料不當成 0**：缺 token 或單價時費用顯示「—」，合併費用註明「不完整」；估算值與實測值分開標示，不併入合計。
- **隱私**：寫入共用資料庫前須遮罩；新增寫入欄位時一併檢查是否需遮罩。資料查詢只顯示本機、本帳號的資料。
- **工具呼叫分類**（`action_kind`）只代表指令類型；不存任何執行結果，不得據此宣稱測試通過。
- **指令與工具參數**（`tool_call.input_text`）：唯一寫入點是 `ingest/`，一律經 `privacy/tool-input.ts`（移除內容 → 遮罩 → 限長 2,000 字元，本機與共用庫皆遮罩）。寫入類工具只留路徑、瀏覽器類工具不存輸入、不回補啟用前的紀錄、超過保存期限即清除。新增來源或工具時須確認這些規則仍然涵蓋。
- **單價**：連共用資料庫時由 AgentMonitorWeb 管理者維護，本程式只讀；以單價對應推算的金額標示「估算」，不併入合計。
- **子 Agent 對話**：其指示以 `sidechain` 保存，任何提問數查詢都必須排除。
- **相容性**：既有用量、成本、監控功能不得無故移除或破壞。
- 設定檔含明文密碼，不得提交；管理者密碼只存雜湊。
- 版號只改 `package.json` 的 `version`。

## 指令與驗證

```powershell
pnpm install
pnpm db:up        # 開發用 PostgreSQL（127.0.0.1:5433）
pnpm dev
pnpm typecheck
pnpm test         # 整合測試需要 pnpm db:up
pnpm build
pnpm release      # 封裝安裝檔（先關閉執行中的 AgentMonitor）
```

- 依修改範圍跑對應的 `scripts/e2e-*.mjs`（需先 `pnpm build` 與 `pnpm db:up`），對照表見 README。
- `e2e-db-down.mjs` 會暫時停止開發資料庫容器；`e2e-real-data.mjs` 會讀取真實對話快照，只可輸出統計。
- 被略過的關卡不算通過；無法驗證的項目須列為驗證缺口。
- 功能變更後同步更新 [README.md](README.md)。

## 修訂紀錄

| 日期 | 摘要 |
|------|------|
| 2026-12-03 | 由根目錄 `AGENTS.md` 分層建立 |
| 2026-12-03 | Antigravity 獨立來源（含 model／token，語意未驗證）、子 Agent 對話、指令與參數收集規則；原「不存指令」約束依需求 `antigravity-source-20261203` 修訂 |
