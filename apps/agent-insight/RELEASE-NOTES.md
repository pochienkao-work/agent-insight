# Release Notes: agent-insight

本文件彙整自 `.runtime/repo-update/repo-update_agent-insight.md` 的差異紀錄，版本編號與該檔一致，作為對外發布說明使用。

## v1 — 2027-01-01 22:06（package.json: 0.1.1）
**新版功能說明**
- 首次記錄的版本為 0.1.1，包含介面（src/）、主程序（src-tauri/）、測試（tests/）、開發腳本（dev/）、文件（docs/）與 start.bat、stop.bat；以下異動在記錄當時尚未提交
- 專案頁不再顯示「Est. cost」欄位、合計費用與缺單價提示，Agent 拆分表也不再顯示「Est. cost」欄位
- 今日總覽暫時不顯示「Est. cost today」卡片，Top projects 清單不再附費用金額
- 圖表改依來源 Agent 上色：專案長條依各 Agent 用量分段，Token 分布長條以 Agent 代表色的深淺呈現
- 今日總覽的 Top projects 清單與 SKILL 占比清單調整了欄寬
- `start.bat` 可加上 `update` 參數：先停止執行中的程式，安裝相依套件後重新建置再啟動
- 今日總覽的測試（`tests/today.test.ts`）已配合費用卡片隱藏調整
- 驗證結果：`pnpm typecheck` 通過、`pnpm test` 3 檔 8 項通過；本次未執行 `cargo test`

**異動明細**
- 首次記錄，版本 0.1.1，目前結構：src/、src-tauri/、tests/、dev/、docs/、start.bat、stop.bat（未提交變更如下）
- 介面移除費用顯示：專案頁的「Est. cost」欄位、合計費用與缺單價提示，以及 Agent 拆分表的「Est. cost」欄位
- 今日總覽的「Est. cost today」卡片暫時隱藏（`showTodayCost = false`）；Top projects 清單不再附費用金額
- 圖表依來源 Agent 上色：專案長條依各 Agent 用量分段，Token 分布長條使用 Agent 代表色深淺
- 調整今日總覽 Top projects 與 SKILL 占比清單的欄寬
- `start.bat` 新增 `update` 參數：先停止執行中的程式，安裝相依套件後重新建置再啟動
- `tests/today.test.ts` 配合費用卡片隱藏調整
- 驗證：`pnpm typecheck` 通過、`pnpm test` 3 檔 8 項通過；本次未執行 `cargo test`
