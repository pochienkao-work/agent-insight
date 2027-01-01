# Release Notes: agent-monitor

本文件彙整自 `.runtime/repo-update/repo-update_agent-monitor.md` 的差異紀錄，版本編號與該檔一致，作為對外發布說明使用。

## 未發布 — 2026-12-03（版號未定，尚未封裝）
**新版功能說明**
- Antigravity（含 Antigravity IDE）成為獨立來源，顯示 model、token 與費用（欄位語意未驗證）
- 子 Agent 對話獨立列出並連回主對話
- 對話明細新增動作時間軸與遮罩後的指令／參數（只記新版之後的紀錄，保存 180 天）
- 共用資料庫的模型單價改由 AgentMonitorWeb 管理者維護

**升級注意**
- 需要資料庫 migration 008、009；既有 Antigravity 紀錄會由「Gemini」改歸屬
- 升級資料庫後，未升級的用戶端會降為唯讀
- 步驟與限制見 `docs/guides/antigravity-upgrade-runbook.md`

## v5 — 2026-11-12 13:01（package.json: 0.2.3）
**新版功能說明**
- 套件版本由 0.2.2 更新為 0.2.3；scripts（10 項）與相依套件數量未變
- `scripts/` 出現 `__pycache__/`（make-icon.cpython-312.pyc，Python 執行產物，不進版控）；無法確認是否為本次新增
- `release/` 內容與前次一致（仍為 AgentMonitor_Setup_0.2.1.exe，與目前版本 0.2.3 不同步，為建置產物）
- 其餘結構（根目錄檔案、`docs/`、`resources/`、`build/`、`src/`、`tests/` 26 個測試檔）未偵測到變化；內容可能已更新，建議人工確認

**異動明細**
- `package.json` 版本由 0.2.2 變為 0.2.3；scripts（10 項，名稱未變）與相依（dependencies 1 項、devDependencies 14 項）數量未變
- `scripts/` 出現 `__pycache__/`（make-icon.cpython-312.pyc，Python 執行產物，不進版控）；前次快照未列出，無法確認是否為本次新增
- `release/` 內容與前次一致（仍為 AgentMonitor_Setup_0.2.1.exe，與目前版本 0.2.3 不同步，為建置產物）
- 根目錄檔案、`docs/`、`resources/`、`build/`、`src/` 各子目錄檔案清單、`tests/`（26 個 `*.test.ts`）與前次快照一致，未偵測到結構變化；內容層級是否有修改無 diff 依據，內容可能已更新，建議人工確認（`src/`、`scripts/`、`tests/` 既有檔案；`README.md` 既有章節）

## v4 — 2026-11-12 13:01（package.json: 0.2.3）
**新版功能說明**
- 套件版本由 0.2.1 更新為 0.2.2；scripts 實際為 10 項（前次紀錄寫 11 項，無法確認是計數誤記還是移除了某項），相依套件數量未變
- 封裝輸出目錄 `release/` 重新出現，含安裝檔 AgentMonitor_Setup_0.2.1.exe 與 .blockmap、build-info.json、builder-debug.yml、builder-effective-config.yaml、win-unpacked/（建置產物，不進版控）
- 新增 codex-reconcile.ts 腳本
- 資料庫 migration 由 001–006 擴充為 001–007（新增 007_tool_call_action_kind.sql）
- 主程式新增 `diagnostics/`（source-gaps.ts）；`sources/` 新增 action-kind.ts、file-path.ts
- 測試檔由 23 個增為 26 個；無法確認新增的是哪三個
- 內容可能已更新，建議人工確認：`README.md`、`src/` 與 `scripts/` 既有檔案

**異動明細**
- `package.json` 版本由 0.2.1 變為 0.2.2；scripts 實際為 10 項（前次紀錄寫 11 項但列出的名稱為 10 項，無法確認是計數誤記還是移除了某項）；相依（dependencies 1 項、devDependencies 14 項）數量未變
- 根目錄 `release/`（封裝輸出）目錄重新出現：含 AgentMonitor_Setup_0.2.1.exe 與 .blockmap、build-info.json、builder-debug.yml、builder-effective-config.yaml、win-unpacked/（建置產物，不進版控）
- `scripts/` 新增 codex-reconcile.ts
- `src/main/db/migrations/` 由 001–006 變為 001–007（新增 007_tool_call_action_kind.sql）
- `src/main/` 新增子目錄 `diagnostics/`（source-gaps.ts）；`sources/` 新增 action-kind.ts、file-path.ts
- `tests/` 由 23 個 `*.test.ts` 增為 26 個；與前次檔名清單無法逐項比對（前次僅記數量），無法確認新增的是哪三個
- 內容可能已更新，建議人工確認：`README.md`、`src/` 與 `scripts/` 既有檔案（無 diff 依據）；`docs/`、`resources/`、`build/` 清單與前次一致

## v3 — 2026-10-21 23:16（package.json: 0.2.1）
**新版功能說明**
- 新增 `RELEASE-NOTES.md` 對外發版說明檔
- 封裝輸出目錄 `release/` 目前已不存在（無法確認移除原因，其為建置產物、不進版控）
- 套件版本由 0.2.0 更新為 0.2.1；scripts（11 項）與相依套件數量未變
- `src/`、`scripts/`、`resources/`、`build/`、`docs/` 與 `tests/`（23 個測試檔）未偵測到結構變化；內容可能已更新，建議人工確認

**異動明細**
- 根目錄新增檔案：`RELEASE-NOTES.md`
- 根目錄 `release/`（封裝輸出）目錄已不存在（前次快照有列出；無法確認移除原因，其為建置產物、不進版控）
- `package.json` 版本由 0.2.0 變為 0.2.1；scripts（11 項）與相依（dependencies 1 項、devDependencies 14 項）數量未變
- `src/`、`scripts/`、`resources/`、`build/`、`docs/` 與 `tests/`（23 個 `*.test.ts`）檔案清單與前次快照一致，未偵測到結構變化；內容層級是否有修改無 diff 依據，內容可能已更新，建議人工確認

## v2 — 2026-10-20 22:51（package.json: 0.2.0）
**新版功能說明**
- 新增 `build/`（含 icon.ico、icon.svg）與 `release/` 目錄
- 新增 tray.png 資源
- 新增 make-icon.py、release.mjs、lib/release-lib.mjs 腳本；端對端驗證腳本（e2e-*.mjs）仍為 9 支
- package.json 的 scripts 新增 release；版本仍為 0.2.0；devDependencies 由 13 項變為 14 項（無法確認新增的是哪一項）
- 資料庫 migration 由 001–005 擴充為 001–006（新增 006_claude_model_prices.sql）
- 新增 admin-auth.ts、`sources/antigravity.ts`、`sources/skill-path.ts`；`sources/` 另有 index.ts、lines.ts、types.ts（前次快照未列出，無法確認是否為本次新增）
- 介面新增 admin-lock.ts、agent-filter.ts（前次快照未列出，無法確認是否為本次新增）
- 測試檔由 20 個增為 23 個（新增 admin-auth、settings-lock、release-lib）
- 內容可能已更新，建議人工確認：package.json（build 設定）、README.md、scripts/e2e-packaged.mjs、src/main/index.ts、src/main/sources/（codex、gemini）、src/main/queries/stats.ts、src/renderer/views/（SkillsView、TodayView）；這些檔案無 diff 依據，僅記錄有異動的可能

**異動明細**
- 根目錄新增子目錄：`build/`（icon.ico、icon.svg）、`release/`（封裝輸出）
- `resources/` 新增 tray.png
- `scripts/` 新增 make-icon.py、release.mjs、lib/release-lib.mjs；e2e-*.mjs 仍為 9 支
- `package.json` scripts 新增 release；版本仍為 0.2.0；devDependencies 由 13 項變為 14 項（無法確認新增的是哪一項）
- `src/main/db/migrations/` 由 001–005 變為 001–006（新增 006_claude_model_prices.sql）
- `src/main/` 新增 admin-auth.ts；`sources/` 新增 antigravity.ts、skill-path.ts；`sources/` 另有 index.ts、lines.ts、types.ts（前次快照未列出，無法確認是否為本次新增）
- `src/renderer/` 新增 admin-lock.ts、agent-filter.ts（前次快照未列出，無法確認是否為本次新增）
- `tests/` 由 20 個 `*.test.ts` 增為 23 個（新增 admin-auth、settings-lock、release-lib 三個檔案）
- 內容可能已更新，建議人工確認：`package.json`（build 設定）、`README.md`、`scripts/e2e-packaged.mjs`、`src/main/index.ts`、`src/main/sources/`（codex、gemini）、`src/main/queries/stats.ts`、`src/renderer/views/`（SkillsView、TodayView）；這些檔案無 diff 依據，僅記錄有異動的可能。對應的開發計畫與摘要可查 `.runtime/dev-pilot/`（settings-lock-20261020、agent-skill-detect-20261020、installer-pack-20261020）

## v1 — 2026-10-20 22:51（package.json: 0.2.0）
**新版功能說明**
- 首次建立現況快照，記錄目前結構：docs/、resources/、scripts/（含 lib/）、src/（main、preload、renderer、shared）、tests/、out/（建置輸出）、package.json（agent-monitor 0.2.0，pnpm）、docker-compose.yml、electron.vite.config.ts、vitest.config.mts、tsconfig*.json、config.example.json

**異動明細**
- 首次記錄，目前結構：docs/、resources/、scripts/（含 lib/）、src/（main、preload、renderer、shared）、tests/、out/（建置輸出）、package.json（agent-monitor 0.2.0，pnpm）、docker-compose.yml、electron.vite.config.ts、vitest.config.mts、tsconfig*.json、config.example.json
