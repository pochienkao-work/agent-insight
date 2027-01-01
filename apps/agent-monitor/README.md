# AgentMonitor

本機 AI Agent 常駐監控（Electron + Vue 3 + PostgreSQL）。定時讀取 **Claude、Codex、Gemini、Antigravity、Copilot** 的本機對話紀錄，去重後存入 PostgreSQL，
並呈現 token 與費用、SKILL／工具使用、每小時使用狀況、提問歷史與每次 session 的產出。畫面頂端的 **Agent 切換器**（全部／Claude／Codex／Gemini／Antigravity／Copilot）
可區別與顯示各 Agent 的內容；每筆紀錄都帶有「Windows 使用者帳號」與「電腦名稱」，資料庫可由本機切換到團隊共用的 PostgreSQL。

- 需求（Claude 版）：`.runtime/req-analyst/claude-monitor-20261018/spec.md`
- 需求（多 Agent、多使用者）：`.runtime/req-analyst/agent-multisource-20261019/spec.md`
- 開發計畫與驗收報告：`.runtime/dev-pilot/<計畫名稱>/`（`plan.md` 為計畫、`step-NNN-output.md` 為各步驟產出、`summary.md` 為執行摘要）；各計畫見下方「開發階段歷程」
- 架構決策：[docs/adr-001.md](docs/adr-001.md)、[docs/adr-002.md](docs/adr-002.md)（多來源與身分）

## 目前結構

| 路徑 | 角色 |
|------|------|
| `src/main/` | Electron 主程序：設定、資料庫連線與 migration（`db/`）、掃描排程（`scan/`）、各 Agent 來源解析（`sources/`：claude、codex、gemini、antigravity、copilot）、管理者密碼（`admin-auth.ts`）、資料來源缺口診斷（`diagnostics/`）、寫入（`ingest/`）、查詢（`queries/`）、遮罩（`privacy/`）、資料遷移（`migration/`） |
| `src/preload/` | preload 橋接 |
| `src/renderer/` | Vue 3 介面：`views/`（今日、專案、SKILL、提問歷史、Session 產出、設定）、`components/`、`router/` |
| `src/shared/` | 主程序與介面共用的型別與常數 |
| `tests/` | vitest 測試 |
| `scripts/` | 端到端驗證腳本、`run.mjs`（以乾淨環境啟動 electron-vite）、`release.mjs` 與 `lib/release-lib.mjs`（封裝流程）、`make-icon.py`（產生圖示）、`codex-reconcile.ts`（Codex 用量內部一致性對帳） |
| `docs/` | 架構決策（ADR） |
| `resources/` | 執行時使用的圖示：`icon.png`（視窗）、`tray.png`（系統匣） |
| `build/` | 封裝用資源：`icon.svg`（圖示原稿）、`icon.ico`（安裝檔與執行檔圖示） |
| `out/` | 建置輸出（`electron-vite build`，不進版控） |
| `release/` | 封裝輸出：安裝檔、`build-info.json`、`win-unpacked/`（不進版控；目前存在，內含 `AgentMonitor_Setup_0.2.1.exe`，執行 `pnpm release` 會重建） |
| `RELEASE-NOTES.md` | 對外發版說明，由 `/repo-update release agent-monitor` 產生 |
| `docker-compose.yml`、`config.example.json` | 開發用 PostgreSQL、設定檔範例 |

技術棧：Electron、Vue 3、vue-router、PostgreSQL（`pg`）、electron-vite、vitest、pnpm。

## 開發階段歷程

本 App 以「需求分析 → 開發計畫 → 逐步執行與驗收」的方式分階段開發：需求在 `.runtime/req-analyst/<名稱>/spec.md`，計畫與每一步的產出在 `.runtime/dev-pilot/<名稱>/`。
每階段結束都有 `summary.md`，其中列出驗證結果與殘留風險；下表依時間順序（日期為 2026-10）。

| # | 階段（計畫名稱） | 時間 | 內容 | 驗證結果（取自該階段 summary） |
|---|------------------|------|------|--------------------------------|
| 1 | `claude-monitor-20261018`（9 步） | 10-18 23:17 – 10-19 00:12 | 起點：獨立 App **ClaudeMonitor**（`apps/claude-monitor`，v0.1.0；目錄現已刪除）。Electron + Vue 3 + PostgreSQL；定時讀取 Claude Code 紀錄；六個畫面（今日總覽、專案統計、SKILL 與時段、提問歷史、Session 產出、設定）；系統匣常駐、單一執行個體 | 有條件通過；116 項測試、8 組端到端（96 項）通過；真實資料 139 個檔案、5,798 則回應 3.1 秒匯入，token 與獨立計算一致 |
| 2 | `agentmon-rename-20261019`（4 步） | 10-19 | 由 ClaudeMonitor 分出 **AgentMonitor**（`apps/agent-monitor`）：改名（資料庫 `agent_monitor`、套件與 appId、`AGENT_MONITOR_*` 環境變數、設定資料夾 `AgentMonitor`）；17 個檔案 | typecheck 通過、116 項測試通過；當時未實跑畫面、端到端與打包 |
| 3 | `agentmon-ynex-ui-20261019`（5 步） | 10-19 | 介面改為 Ynex 風格（紫色主色、卡片、側欄；沿用系統亮暗模式） | typecheck、116 項測試、build、19 項端到端通過；暗色模式部分頁面未目視 |
| 4 | `agent-multisource-20261019`（10 步） | 10-19 23:24 起 | **多 Agent、多使用者**（v0.1.0 → 0.2.0）：Codex、Gemini、Copilot 來源；身分（Windows 帳號＋電腦名稱）；Agent 切換器；共用資料庫（本機保留原文、共用庫寫入前遮罩）；預設單價；歷史遷移與離線補收 | 有條件通過；239 項測試、9 組端到端通過；Copilot 與 Gemini 回應欄位無真實樣本，未驗證 |
| 5 | `settings-lock-20261020`（6 步） | 10-20 17:10 | 「設定」入口移到左下角「使用者」選單；開啟需管理者密碼；可變更密碼（雜湊存資料庫） | 255 項測試通過；`e2e-history` 當時失敗、原因未查明（見該階段 summary） |
| 6 | `agent-skill-detect-20261020`（6 步） | 10-20 21:20 – 21:27 | Codex、Gemini（Antigravity）的 SKILL 識別：由讀取 `SKILL.md` 的工具呼叫推斷，以次數呈現 | 270 項測試通過；以本機真實紀錄驗證 Codex 9 次、Antigravity 29 種 SKILL；Gemini CLI 無樣本，未驗證 |
| 7 | `installer-pack-20261020`（6 步） | 10-20 21:59 – 22:23 | **安裝檔封裝機制**：`pnpm release`、新圖示、檔名 `AgentMonitor_Setup_<版本>.exe`、版本單一來源、封裝腳本與建置紀錄（見「封裝安裝檔」） | 279 項測試通過；完整封裝約 2 分鐘，七個關卡通過；未實際安裝、未簽章 |

- 另有一份品質紀錄：`.runtime/dev-pilot/quick-logs/`（小型修改的輕量紀錄）。
- 架構決策：`docs/adr-001.md`（桌面框架、資料庫保護、設定方式）、`docs/adr-002.md`（多來源與身分）。
- 目前版本 **0.2.3**（`package.json`）。早期的獨立版本 ClaudeMonitor（`apps/claude-monitor`）已由使用者手動刪除，不再維護；它的需求與開發紀錄仍保留在 `.runtime/`（`req-analyst/claude-monitor-20261018`、`dev-pilot/claude-monitor-20261018`）。

### 開發工作流程（沿用到每個階段）

1. **需求**：把模糊的想法收斂成需求規格（`.runtime/req-analyst/<名稱>/spec.md`）。小修改可略過。
2. **計畫**：`/dev-pilot plan` 產生 `plan.md`，列出步驟、依賴、風險與假設，**使用者確認後**才執行。
3. **執行**：`/dev-pilot execute <名稱> [auto|manual]`；每步先把狀態寫成「執行中」，完成後寫 `step-NNN-output.md` 與狀態；失敗即暫停。
4. **驗收**：每階段最後一步做整合驗證並裁定通過、有條件通過或不通過；**無法驗證的項目要寫成驗證缺口**，不當作通過。
5. **審查與除錯**：`/code-reviewer run <名稱>` 審查；發現 bug 用 `/debugger`；不改外部行為的整理用 `/refactor`。
6. **文件**：README 與 ADR 隨階段更新；每階段的 `summary.md` 記錄與計畫的差異與殘留風險。

## 前置條件

| 項目 | 用途 | 備註 |
|------|------|------|
| Windows 10／11 | 執行與封裝（只做 Windows） | 開發與驗證在 Windows 11 |
| Node.js | 開發、建置、封裝 | 開發與驗證使用 v24.14.0；其他版本未測試 |
| pnpm | 套件管理 | 開發環境為 11.5.2；`pnpm-workspace.yaml` 用 `allowBuilds` 明確允許 `electron`、`esbuild` 執行安裝腳本 |
| Docker Desktop | 開發用 PostgreSQL（`pnpm db:up`） | **使用者須先自行安裝並啟動**；應用程式不負責安裝 |
| Python 3 + Pillow + numpy | 只在要重新產生圖示時需要 | 一般開發與封裝不需要 |

終端機建議用 PowerShell。若在 VS Code 內建終端機執行 Electron 無法開窗，是因為該終端機設了 `ELECTRON_RUN_AS_NODE=1`；`pnpm dev`、`pnpm preview` 已透過 `scripts/run.mjs` 自動移除，直接執行 `electron` 時才需要自行處理。

## 開發環境建置（從零開始）

1. **取得原始碼**，進入本 App 目錄：`cd apps\agent-monitor`。
2. **安裝相依套件**：`pnpm install`（`postinstall` 會下載 Electron 執行檔，第一次需要網路）。
3. **啟動開發用資料庫**：`pnpm db:up`，確認 `docker ps` 看得到 `agent-monitor-db`（PostgreSQL 17，只綁 `127.0.0.1:5433`）。帳密見下方「開發用資料庫帳號」。
4. **啟動應用程式**：`pnpm dev`。首次啟動會自動建立資料庫與資料表（migration），並建立各 Agent 的掃描基準線（不匯入歷史）；視窗關閉只會縮到系統匣。
5. **（選用）匯入歷史**：左下角「使用者」→「設定」（預設管理者密碼見「設定的入口與管理者密碼」）→ 手動匯入。
6. **驗證環境正常**：`pnpm typecheck`、`pnpm test`（整合測試需要步驟 3 的資料庫）。
7. **日常修改循環**：改程式 → `pnpm dev` 看畫面 → `pnpm typecheck` ＋ `pnpm test` → 必要時跑對應的端到端腳本（見「端到端驗證腳本」）。

常見修改的位置：

| 想做的事 | 做法 |
|----------|------|
| 新增資料庫欄位／資料表 | 在 `src/main/db/migrations/` 新增下一號 `NNN_名稱.sql`（建置時由 Vite 打包進主程序，依檔名排序套用）；**建立檔案不等於已套用到各環境**，要實際啟動程式或執行 migrate 並以 `schema_migrations` 與實際表結構確認；共用資料庫需由管理者升級 |
| 新增一個 Agent 來源 | 在 `src/main/sources/` 寫 adapter（`discover` 列檔、`parseFile` 或 `parseLine` 解析）；在 `sources/index.ts` 的 `ADAPTERS` 與 `buildSourceRoots` 登錄；在 `src/shared/sources.ts` 補代碼、顯示名稱與是否有 token；補 `config.ts` 的掃描目錄與測試。**欄位格式務必先用真實紀錄確認**，沒有樣本的部分要在檔頭與 README 標示「未驗證」 |
| 調整模型單價 | 預設值在 migration（如 `005_default_prices.sql`，附來源與查證日期）；使用者可在「設定」畫面自行修改 |
| 改圖示 | 見「封裝安裝檔」的圖示說明 |

## 開發指令

```powershell
pnpm install
pnpm db:up        # 啟動開發用 PostgreSQL（127.0.0.1:5433）
pnpm dev          # 啟動應用程式（會自動移除 ELECTRON_RUN_AS_NODE）
pnpm typecheck    # 型別檢查
pnpm test         # 單元、整合與元件測試（整合測試需要 pnpm db:up）
pnpm build        # 建置
pnpm preview      # 用建置結果（out/）啟動，確認畫面
pnpm db:down      # 停止開發用 PostgreSQL（資料保留在磁碟區）
pnpm release      # 一個指令封裝安裝檔：檢查 → 測試 → 建置 → 打包 → 驗證 → 建置紀錄（見下方「封裝安裝檔」）
pnpm dist         # 只建置並打包（不含檢查與驗證，輸出到 release/）
```

## 封裝安裝檔

```powershell
pnpm db:up        # 打包版驗證需要資料庫（沒開也能封裝，但驗證會被標為缺口）
pnpm release      # 完整流程；產出 release/AgentMonitor_Setup_<版本>.exe
```

| 關卡 | 內容 |
|------|------|
| 前置檢查 | 偵測 `AgentMonitor.exe` 是否執行中（執行中會失敗，請先關閉）；清除舊的 `release/` |
| 型別檢查與測試 | `pnpm typecheck`、`pnpm test` |
| 建置 | `pnpm build` |
| 打包 | `electron-builder --win --publish never`（只產生本機安裝檔，不發佈） |
| 安裝檔內容檢查 | `app.asar` 不得含 `config.json`、`.env*`、測試檔、`.map`，且須含圖示與主程式 |
| 打包版驗證 | 跑 `scripts/e2e-packaged.mjs`（直接啟動 `release/win-unpacked`，不執行安裝程式）；連不上資料庫（127.0.0.1:5433）時標為「略過」 |
| 建置紀錄 | 寫入 `release/build-info.json` |

- 參數：`--skip-tests`（略過型別檢查與測試）、`--skip-e2e`（略過打包版驗證）、`--strict`（有任何關卡被略過就以失敗結束）。**被略過的關卡不算通過**：`build-info.json` 的 `verified` 會是 `false`，結尾也會列出驗證缺口。
- `release/build-info.json` 記錄版本、建置時間、安裝檔檔名與大小、SHA-256、Node 與 Electron 版本、各關卡結果，以及是否簽章；不含帳密或環境變數。核對安裝檔是否被更動：`Get-FileHash release\AgentMonitor_Setup_<版本>.exe -Algorithm SHA256` 並與紀錄比對。
- **升版**：只改 `package.json` 的 `version`。安裝檔檔名、檔案屬性、畫面（使用者 →「基本資料」）與 `e2e-packaged` 的期望值都由它帶出。
- **圖示**：原稿為 `build/icon.svg`；`python scripts/make-icon.py`（需 Pillow、numpy）重新產生 `build/icon.ico`、`resources/icon.png`（視窗）與 `resources/tray.png`（系統匣），要改設計請改該腳本開頭的參數。
- **安裝**：執行 `AgentMonitor_Setup_<版本>.exe`，可選安裝位置，預設只安裝給目前使用者。安裝檔**不含資料庫**，須先自行安裝並啟動 Docker Desktop 與 PostgreSQL（見「前置條件」）。
- **解除安裝**：由 Windows「已安裝的應用程式」移除；**不會刪除**使用者資料（`%APPDATA%\AgentMonitor` 的設定檔，以及資料庫內容），需要的話請自行刪除。
- 已安裝版或先前打包的 `AgentMonitor.exe` 執行中時無法重新封裝；開發版（`pnpm dev`）執行中不受影響（`e2e-packaged` 使用獨立的暫存 userData）。

### 修改程式後重新建置並產生安裝檔

這是日常「改了程式 → 出新安裝檔」的完整流程；`out/`、`release/` 都是建置產物（不進版控），**不要手動修改**，每次封裝都會重建。

| 步驟 | 做什麼 | 指令／說明 |
|------|--------|------------|
| 1. 修改並驗證 | 改程式碼，用開發模式看畫面 | `pnpm dev`（需 `pnpm db:up`） |
| 2. 自動檢查 | 型別檢查與單元、整合、元件測試 | `pnpm typecheck`、`pnpm test` |
| 3. 依影響範圍跑端到端 | 只跑與修改相關的腳本（見下表），確認真實 Electron 畫面行為 | `node scripts/e2e-<名稱>.mjs`（需先 `pnpm build` 與 `pnpm db:up`） |
| 4. 確認資料庫變更 | 若新增了 migration：實際啟動程式讓它套用，並檢查 `schema_migrations` 與表結構；共用資料庫需由管理者先升級（舊版會被拒絕連線） | 見「常見修改的位置」與「多使用者與共用資料庫」 |
| 5. 決定版號 | 修改 `package.json` 的 `version`（建議：修正與文字 → PATCH；向下相容的新功能 → MINOR；資料庫或設定檔不相容 → MAJOR） | 版號只改這一處 |
| 6. 更新文件 | README 對應章節、「開發階段歷程」、「已知限制」；需要同步現況紀錄與對外說明時，依序執行 `/repo-update update agent-monitor`、`/repo-update release agent-monitor`（先 update 再 release） | `release` 只彙整既有差異紀錄，不會自己掃描 |
| 7. 關閉執行中的程式 | 結束已安裝版、先前打包的 `win-unpacked` 與系統匣中的 AgentMonitor；開發版（`pnpm dev`）可不關 | 否則封裝的前置檢查會失敗 |
| 8. 啟動資料庫 | `pnpm db:up` | 沒啟動時打包版驗證會被標為「略過」 |
| 9. 封裝 | `pnpm release` | 自動重跑 typecheck、測試、建置、打包、安裝檔內容檢查、打包版驗證、寫建置紀錄 |
| 10. 檢查結果 | 結尾沒有「驗證缺口」；`release/build-info.json` 的 `verified` 為 `true`；檔名含新版號；SHA-256 與紀錄相同 | 見下方「發佈新版的完整步驟」第 6、7 步 |
| 11. 交付或升級 | 把 `release\AgentMonitor_Setup_<新版號>.exe` 連同 SHA-256 交給使用者；已安裝的電腦執行新版安裝檔即可升級（覆蓋安裝是否保留設定與資料**尚未實測**） | 見「在使用者電腦安裝」 |

依修改內容挑選要跑的端到端腳本（細節見「端到端驗證腳本」）：

| 改了什麼 | 建議腳本 |
|----------|----------|
| 畫面、圖表、SKILL／工具顯示 | `e2e-screens.mjs`、`e2e-history.mjs` |
| 設定畫面、管理者密碼 | `e2e-settings.mjs` |
| 掃描、各 Agent 的解析與匯入、Agent 切換器、共用資料庫 | `e2e-scan.mjs`、`e2e-multisource.mjs` |
| 資料庫連線與重連 | `e2e-db-down.mjs`（會暫時停止 `agent-monitor-db` 容器） |
| 視窗、系統匣、單一執行個體 | `e2e-lifecycle.mjs` |
| 打包設定、圖示、版本號 | `e2e-packaged.mjs`（`pnpm release` 已包含） |
| 動到解析或查詢的效能 | `e2e-real-data.mjs`（讀真實對話快照，只輸出統計） |

另有兩個常用捷徑：

- **只想確認畫面、不出安裝檔**：`pnpm build` 後 `pnpm preview`。
- **內部試用、不作正式交付**：`pnpm release --skip-tests --skip-e2e`（約 1 分鐘內完成，`verified` 為 `false`，請勿當正式版交付）。

注意：直接執行 `release\win-unpacked\AgentMonitor.exe` 目視確認時，它會讀取你真實的設定檔與資料庫，並與開發版、已安裝版搶同一個單一實例鎖，請先關閉其他實例。

### 發佈新版的完整步驟

1. **改版本**：只改 `package.json` 的 `version`（語意化版本）。
2. **更新文件**：在「開發階段歷程」補上這一階段，必要時更新「已知限制」。
3. **關閉執行中的 AgentMonitor**（含系統匣；否則前置檢查會失敗）。
4. **啟動資料庫**：`pnpm db:up`（否則打包版驗證只會被標為「略過」）。
5. **封裝**：`pnpm release`。成功時最後會印出安裝檔位置；若有被略過的關卡會列出「驗證缺口」。
6. **檢查產物**（都在 `release/`）：

   | 檔案 | 說明 |
   |------|------|
   | `AgentMonitor_Setup_<版本>.exe` | 安裝檔（約 107 MB，未簽章） |
   | `AgentMonitor_Setup_<版本>.exe.blockmap` | 差異更新用的區塊對照（目前未使用自動更新） |
   | `build-info.json` | 建置紀錄；`verified` 必須為 `true` 才代表所有關卡都實際通過 |
   | `win-unpacked/` | 未安裝版（可直接執行 `AgentMonitor.exe`，供驗證用） |
   | `builder-debug.yml` | electron-builder 的除錯資訊 |

7. **核對雜湊**：`Get-FileHash release\AgentMonitor_Setup_<版本>.exe -Algorithm SHA256` 與 `build-info.json` 的 `installer.sha256` 相同。
8. **（建議）在乾淨環境實測**安裝、啟動、解除安裝（見下方「在使用者電腦安裝」），再交付；目前**尚未實測**過。
9. **交付**：安裝檔與其 SHA-256 一併提供；說明未簽章會出現 SmartScreen 警告，以及需先備妥資料庫。

### 手動分步封裝（除錯時使用）

`pnpm release` 等同依序執行下列指令；某一關失敗時可單獨重跑：

```powershell
pnpm typecheck
pnpm test
pnpm build                                          # 產生 out/
pnpm exec electron-builder --win --publish never    # 產生 release/
node scripts/e2e-packaged.mjs                       # 打包版端對端驗證（需 pnpm db:up）
```

- 第一次打包需要網路（下載 Electron 與打包所需元件）；實測在 `pnpm build` 後約 40 秒內完成，整個 `pnpm release`（含測試與驗證）約 2 分鐘。
- 要快速出一個**不作為正式交付**的安裝檔：`pnpm release --skip-tests --skip-e2e`（`verified` 會是 `false`）。

### 在使用者電腦安裝（尚未在乾淨環境實測，以下為預期流程）

1. **備妥資料庫**（安裝檔不含資料庫）：
   - 使用團隊共用的 PostgreSQL：向管理者取得連線資訊，之後在設定檔填入（見步驟 2）。
   - 使用本機資料庫：安裝並啟動 Docker Desktop 後執行（等同開發用 `docker-compose.yml`；請把 `<管理者密碼>` 換成自己的密碼，不要沿用範例預設值）：

     ```powershell
     docker run -d --name agent-monitor-db --restart unless-stopped `
       -e POSTGRES_DB=agent_monitor -e POSTGRES_USER=cm_admin -e POSTGRES_PASSWORD=<管理者密碼> `
       -p 127.0.0.1:5433:5432 -v agent-monitor-data:/var/lib/postgresql/data postgres:17
     ```

2. **建立設定檔**（建議）：`%APPDATA%\AgentMonitor\config.json`，內容依 `config.example.json`，把 `password`、`adminPassword` 換成自己的值（`adminPassword` 要與步驟 1 的 `POSTGRES_PASSWORD` 相同）。沒有設定檔時程式使用開發預設帳密，只適合本機試用；設定檔含明文密碼，請限制檔案權限。
3. **執行** `AgentMonitor_Setup_<版本>.exe`：Windows SmartScreen 可能顯示「未知的發行者」，需要選擇「其他資訊」→「仍要執行」。可選安裝位置，預設只安裝給目前使用者。
4. **首次啟動**：自動建立資料庫與資料表，各 Agent 只建立掃描基準線；程式縮在系統匣常駐。左下角「使用者」→「基本資料」可確認版本、電腦名稱與帳號。
5. **匯入歷史資料**（選用）：「使用者」→「設定」→ 手動匯入。
6. **升級**：直接執行新版安裝檔（覆蓋安裝是否保留設定與資料，**尚未實測**）。**解除安裝**：Windows「已安裝的應用程式」；依設定不會刪除設定檔與資料庫內容。

### 封裝疑難排解

| 現象 | 原因與處理 |
|------|------------|
| 前置檢查失敗：偵測到 `AgentMonitor.exe` 正在執行 | 關閉系統匣的 AgentMonitor（或在工作管理員結束 `AgentMonitor.exe`）後重跑；開發版（`pnpm dev`）不受影響 |
| 打包版驗證被標為「略過」 | 連不上 `127.0.0.1:5433`，先 `pnpm db:up`；略過的關卡不算通過 |
| `e2e-packaged` 逾時：取得畫面偵錯連線 | 通常是已有同一個 userData 的實例佔用單一實例鎖；腳本已改用獨立暫存 userData，若仍發生請檢查是否有殘留的 `AgentMonitor.exe` |
| 找不到預期的安裝檔 | 檔名由 `package.json` 的 `build.nsis.artifactName` 決定，檢查該設定與 `version` |
| 安裝檔內容檢查失敗 | `app.asar` 含了不該有的檔案（設定檔、`.env`、測試檔、`.map`）；檢查 `package.json` 的 `build.files` 白名單 |
| 圖示沒有更新 | 重跑 `python scripts/make-icon.py` 與 `pnpm release`；Windows 的圖示快取可能暫時顯示舊圖 |
| electron-builder 出現 Implicit publishing 警告 | 已以 `--publish never` 關閉；手動執行 electron-builder 時請自行加上 |
| 下載 Electron 或元件失敗 | 檢查網路與代理設定後重跑 |

## 測試

- 單元、整合與元件測試位於 `tests/`（26 個 `*.test.ts`），以 `pnpm test`（`vitest run`）執行，設定見 `vitest.config.mts`；整合測試需要 `pnpm db:up`。
- 端到端驗證請見下方「端到端驗證腳本」。

## 設定

設定檔預設位置為 `%APPDATA%\AgentMonitor\config.json`（可用環境變數 `AGENT_MONITOR_CONFIG` 覆寫），範例見 `config.example.json`。
資料庫連線可直接在應用程式左下角「使用者」→「設定」→「資料庫連線」修改（含測試連線、儲存並重新連線），不必手動編輯檔案。

各 Agent 讀取紀錄的位置（`scan` 區段，空字串＝預設位置，目錄不存在不會報錯）：

| 設定 | 預設位置 | 說明 |
|------|----------|------|
| `projectsDir` | `~/.claude/projects` | Claude Code（CLI 與 VS Code 擴充） |
| `codexDir` | `~/.codex/sessions` | Codex（CLI 與 VS Code 擴充共用；`.jsonl` 與壓縮的 `.jsonl.zst` 都支援） |
| `geminiDir` | `~/.gemini/tmp` | Gemini CLI（`<專案>/chats/session-*.jsonl`）。另固定掃描整個 `~/.gemini`，重疊的檔案依路徑去重 |
| `antigravityDir` | `~/.gemini` | Antigravity 各應用目錄的上層（`antigravity`、`antigravity-ide`…）：`brain/<對話 UUID>/.system_generated/logs/transcript_full.jsonl`、`conversations/<UUID>.db`（model／token）、`conversation_summaries.db`（子 Agent） |
| `copilotDir` | `%APPDATA%/Code/User/workspaceStorage` | GitHub Copilot Chat（VS Code）；VS Code Insiders 等請改此設定 |
找不到設定檔時使用預設值（開發用資料庫帳密，僅限本機開發）。**設定檔含明文資料庫密碼，請限制檔案存取權限。**

掃描間隔與各模型單價可在應用程式的「設定」畫面修改，並以資料庫中的設定為準。

### 設定的入口與管理者密碼

- 「設定」不在左側導覽，入口在左下角「使用者」→「設定」；開啟前須輸入**管理者密碼**。驗證成功後可進入，離開設定頁即重新上鎖，重開程式也需重新輸入。
- **預設密碼為 `#6225`**（尚未變更前沿用）。請在「設定」→「管理者密碼」盡快變更；變更需輸入目前密碼，新密碼 4～128 字元且不得與目前密碼相同。
- 密碼只以 scrypt 雜湊存於資料庫（`app_setting`，scope 為 `global`，key 為 `admin.passwordHash`），不存明文；**共用同一資料庫的使用者共用同一組密碼**。無需 migration。
- 連續輸錯 5 次會暫時鎖定 30 秒。
- 限制：資料庫連不上時無法讀取已變更的密碼，此時**只接受預設密碼**，才能進入設定修正連線；資料庫版本較新（唯讀）時無法變更密碼。
- 這是畫面層的存取確認，不是強安全邊界；資料庫與設定檔仍須以帳號權限與檔案權限保護。

### 開發用資料庫帳號（預設值）

`pnpm db:up` 啟動的 Docker 容器 `agent-monitor-db`（PostgreSQL 17，`127.0.0.1:5433`，資料庫 `agent_monitor`）使用以下**開發用預設帳密**，
沒有設定檔時應用程式也使用同一組：

| 帳號 | 密碼 | 用途 |
|------|------|------|
| `cm_admin` | `dev-admin-change-me` | 超級使用者；僅用於建立資料庫與資料表（migration） |
| `cm_app` | `dev-app-change-me` | 應用程式平常使用的低權限帳號；只能讀寫資料，不能改 schema |

- **只適合本機開發**：容器只綁 `127.0.0.1`。實際使用請在設定檔中改用自己的密碼，不可沿用預設值。
- `cm_admin` 的密碼來自 `docker-compose.yml`（可用環境變數 `CM_ADMIN_PASSWORD` 覆寫），且是**第一次建立資料卷時**寫入資料庫；之後再改環境變數不會改掉既有密碼，需用 `ALTER ROLE` 修改，或刪除資料卷重建（會清空資料）。改了之後，設定檔的 `adminPassword` 要同步修改。
- `cm_app` 由應用程式啟動時建立，並依設定檔的 `password` 重設，所以改設定檔即可換密碼。

## 監控的 Agent 與可取得的資料

| Agent | 提問／回應 | token 與費用 | SKILL／工具 | 備註 |
|-------|-----------|--------------|-------------|------|
| Claude | ✅ | ✅ | SKILL、工具呼叫 | 已驗證 |
| Codex | ✅（含斜線指令名稱） | ✅（含快取；reasoning 已含在輸出內） | 工具呼叫；SKILL（讀取 SKILL.md，次數推估） | session 標題讀自 `~/.codex/session_index.jsonl` 的 `thread_name`（與 `sessions` 同層；舊資料需於「設定 → 匯入歷史資料」重新匯入才會補上標題與指令；索引在 rollout 沒變動時才更新的標題，需重新匯入才會反映）。斜線指令只認提問開頭「`/名稱` 後接空白或結尾」，不處理 `$skill` 語法。已用真實紀錄驗證；有 context compaction 的 session，token 會比 Codex 自己的累計值多（約 1.5%），因為 compaction 呼叫也是實際消耗 |
| Gemini（CLI） | 只有提問 | ❌ 本機紀錄沒有 token／model | `activate_skill`（推測，未驗證） | 只統計次數與時間，費用顯示「—」。回應訊息的欄位為依公開格式推測，**未用真實資料驗證** |
| Antigravity（含 IDE） | ✅（子 Agent 對話獨立列出） | model 與 token 取自對話 `.db`（**欄位語意未驗證**） | 工具呼叫；SKILL（讀取 SKILL.md，次數推估） | 兩個應用目錄的同一對話只計一次；標題取自 `conversation_summaries.db` 的 `title`，沒有則用 `preview` 第一行（內容性質未確認，遮罩規則同其他標題，限 80 字），子 Agent 再沒有則顯示其名稱；桌面程式與 CLI 沒有樣本（**未驗證**）；`.pb` 舊格式未分析。`.db` 以複製到暫存目錄的方式讀取，不改動原檔 |
| Copilot | 依推測的格式解析 | ❌ 未知 | ❌ | 本機沒有任何實際對話可驗證；**未用真實資料驗證**，Copilot CLI 與 Gemini Code Assist 不支援 |

- **SKILL 的口徑**：Claude 依 AI 回應的 `attributionSkill` 歸屬（有訊息數與 token）。Codex、Gemini（Antigravity）的紀錄沒有 SKILL 欄位，改由工具呼叫的參數中「讀取 `…/<名稱>/SKILL.md`」推斷，
  單獨篩選該 Agent 時以**讀取次數**呈現（無 token，且讀取不一定代表實際依該 SKILL 執行）；寫入或編輯 SKILL.md 的呼叫不計入。已匯入的舊資料不會自動補上，需重置掃描進度（`scan_state`）後重新匯入。
- 缺 token 或缺單價的 Agent，費用顯示「—」，「全部」的合併費用註明「不完整」，**不會把缺資料當成 0 加總**。
- 費用是依單價推算的估算值：內建 OpenAI（gpt-5.5、gpt-5.4-mini、gpt-5.6-terra、gpt-5.6-luna）與 Google Gemini 系列的預設單價
  （來源與查證日期見 `src/main/db/migrations/005_default_prices.sql`；長上下文加價未計入），查不到官方價目的模型（如 `codex-auto-review`）不預設，請在設定頁自行填寫。

## 指令與工具參數

各 Agent 的工具呼叫另保存指令與參數（`tool_call.input_text`），在「提問歷史」的對話明細以時間軸顯示：

- 寫入前移除檔案內容（寫入類工具只留路徑；patch、heredoc／here-string 內文移除）→ 遮罩（本機與共用資料庫皆是）→ 限 2,000 字元。
- 瀏覽器操作類工具不存輸入；任何執行結果都不保存；Copilot 紀錄沒有可確認的參數欄位。
- 只記錄本版第一次執行之後的工具呼叫，重新匯入不回補。
- 保存 180 天（Web 管理者可調整），每次掃描清除到期內容。

模型單價：本機資料庫可在「設定」編輯；共用資料庫由 AgentMonitorWeb 管理者維護，這裡唯讀。模型沒有本身單價但有管理者設定的單價對應時，另列「估算」金額，不併入合計。

## 多使用者與共用資料庫

- **身分**：每筆紀錄帶有 Windows 使用者帳號與電腦名稱；畫面與所有查詢**只顯示這台電腦、這個帳號**的資料（資料庫層不阻擋，隔離由應用程式負責）。左下角「使用者」→「基本資料」可看到電腦名稱、帳號與版本。
- **本機資料庫**（連線主機 `localhost`、`127.0.0.1`、`::1`）：保留對話原文，由本程式自動套用資料庫升級（migration）。
- **共用資料庫**（其他主機）：
  - 提問與回應全文、session 標題在寫入前**遮罩**帳號密碼、API 金鑰／Token、信用卡號、個資（身分證、電話、email、台灣地址），格式為 `[已遮罩:類型]`。
    遮罩為盡力而為：姓名無法辨識、地址只涵蓋常見格式、自然語言中說出的密碼無法辨識；內網 IP、主機名稱與私有金鑰不在遮罩範圍。
  - 預設**不**自動升級資料庫，只檢查版本：資料庫較舊 → 拒絕連線並提示管理者升級；資料庫較新 → 只能讀取。
- **管理者建立／升級共用資料庫**：在設定檔的 `database` 加上 `"migrate": "auto"`、`adminUser`、`adminPassword`，由管理者的 AgentMonitor 連到共用庫執行一次；一般使用者的設定不需要管理帳密。
- **從本機切換到共用庫**：在設定頁儲存新連線後，會記下原本的本機連線，並出現「遷移歷史資料到共用資料庫」按鈕；遷移會把屬於這台電腦與你的帳號的歷史資料**先遮罩再寫入**，可重複執行，不會產生重複資料，本機資料庫不會被修改。
- **資料庫連不上時**：應用程式照常運作並每個週期自動重連；恢復後依掃描進度補收中斷期間的紀錄（前提是來源紀錄檔仍存在）。

## 運作方式

- 首次啟動只記錄既有檔案的位置，**不會匯入歷史資料**（每個 Agent 各自建立基準線）；之後每個掃描週期（預設 10 分鐘）只讀新增內容。要納入過去的對話，請到「設定」手動匯入（可只勾選部分 Agent，可重複執行，不會產生重複資料）。
- Gemini 與 Copilot 的紀錄是「整批取代」式更新，檔案變動時會整個重新讀取；基準線之後正在寫入的 session，會在下次變動時被整個匯入一次。
- 資料庫連不上時顯示提示並重試 3 次，之後可按「重新連線」，下個掃描週期也會自動再試。
- 關閉視窗只是縮到系統匣；再次啟動會叫回既有視窗（單一執行個體）。

## 端到端驗證腳本（`scripts/`）

這些腳本會啟動真正的 Electron 應用程式，使用隔離的暫存資料庫與假資料，不會動到真實的 `~/.claude` 與開發用資料庫
（`e2e-real-data` 例外地讀取真實對話，但只複製成暫存快照、只輸出統計，結束後全部刪除）。執行前需 `pnpm build` 與 `pnpm db:up`。

| 腳本 | 驗證內容 |
|------|----------|
| `e2e-scan.mjs` | 定時掃描：基準線、一個週期內寫入新內容 |
| `e2e-settings.mjs` | 設定畫面 |
| `e2e-screens.mjs` | 今日總覽、專案統計、SKILL 與時段 |
| `e2e-history.mjs` | 提問歷史與 Session 產出 |
| `e2e-db-down.mjs` | 資料庫連不上與恢復（會暫時停止 `agent-monitor-db` 容器） |
| `e2e-multisource.mjs` | 多 Agent：Claude／Codex／Gemini 匯入、Agent 切換器、使用者選單、他人資料不出現、資料庫連線設定（測試連線、儲存、切到共用庫、切回） |
| `e2e-lifecycle.mjs` | 單一執行個體、關閉視窗縮到系統匣 |
| `e2e-packaged.mjs` | 打包後的程式（`release/win-unpacked`；需先打包，通常由 `pnpm release` 呼叫；使用獨立的暫存 userData，版本號與 `package.json` 比對） |
| `e2e-real-data.mjs` | 以真實對話快照核對匯入正確性與效能 |

注意：本機已安裝版 AgentMonitor 執行中時，除 `e2e-packaged` 外的腳本會因共用 Electron `userData` 的單一實例鎖而逾時，且 Gemini／Antigravity 預設仍會讀到真實 `~/.gemini`；需先結束安裝版，或在隔離環境執行。

效能量測：`CM_PERF=1 CM_PERF_ROWS=300000 pnpm exec vitest run tests/perf.test.ts`。

## 已知限制

- 資料庫不加密；本機資料庫全文明文存放（使用者已接受，之後再改）。共用資料庫只存遮罩後的全文，但遮罩不保證完全消除機敏資訊。
- 設定檔為明文，含資料庫密碼（切換到共用庫後還會記下原本本機連線的應用帳密），請限制檔案的存取權限。
- Gemini CLI、Copilot 沒有 token 資料；Copilot、Gemini 的回應欄位未用真實資料驗證（見上表）。沒有 token 紀錄的來源會在「全部」模式的來源拆分表顯示獨立的**估算**（`chars_v1`：依已保存的對話文字長度推算，是下限、誤差大，不併入任何合計，不估算費用）。
- Codex 的 `apply_patch`（含 `exec` 內嵌 patch）與 Antigravity 的 `TargetFile` 會記錄為變更檔案（本機 Codex 紀錄 1267 筆實測可取）；一個 patch 改多個檔案時只記第一個。舊資料需在「設定 → 匯入歷史資料」重新匯入才會補上路徑。
- 工具呼叫的動作分類（`tool_call.action_kind`：test／lint／build／commit，migration 007）以關鍵字判斷，會有誤判；不保存執行結果，**無法判定測試是否通過**。Gemini CLI 的指令欄位名稱（`run_shell_command`）未用真實樣本驗證。
- 指令與工具參數的遮罩為盡力而為，無法保證擋下所有密碼、金鑰、客戶資料或嵌在指令中的檔案內容（見下方「指令與工具參數」與[上線手冊](../../docs/guides/antigravity-upgrade-runbook.md)）。
- 設定頁的「資料來源缺口」只讀取本機檔案，說明各 Agent 資料較少的原因（例如 Antigravity 紀錄沒有 token），不會修改任何設定。Gemini CLI telemetry 尚未支援解析（無真實樣本可驗證）。
- Codex 用量可用 `npx vite-node scripts/codex-reconcile.ts` 做**內部一致性**對帳（解析結果 vs. rollout 自身累計值）；與帳單或 Codex 介面數字的比對需要使用者提供對照值，尚未完成。
- **共用資料庫升級提醒**：migration 007～009 需由管理者先套用；套用後尚未升級的 AgentMonitor 用戶端會因資料庫版本較新而降為唯讀。步驟見[上線手冊](../../docs/guides/antigravity-upgrade-runbook.md)。
- 預設單價不含長上下文加價（OpenAI >272K、Gemini 2.5-pro／3.1-pro >200K 的輸入），超過門檻的呼叫費用會被低估。
- 開機自動啟動只在**打包版**生效：安裝後第一次啟動時註冊（使用者 Run 登錄），之後電腦重啟登入 Windows 會自動以 `--hidden` 啟動並縮在系統匣；解除安裝時**尚未**處理清除該登錄項目（會殘留一筆指向已不存在檔案的項目，無害但需手動清理）。若要停用，請至「工作管理員 → 啟動應用程式」。尚未在乾淨環境實測重開機行為。
- Session 的「檔案變更」由 Edit、Write、`apply_patch` 等工具呼叫推算，不含 Bash 產生的檔案。
- 安裝檔**未簽章**：Windows SmartScreen 可能顯示「未知的發行者」警告，企業環境也可能被政策擋下；簽章（需憑證）尚未納入封裝流程。
- 安裝檔**尚未在乾淨的 Windows 環境實測**安裝與解除安裝；`pnpm release` 的打包版驗證只啟動 `win-unpacked`，不執行安裝程式。
- 不含自動更新；升級需手動安裝新版安裝檔。
- 圖示為自行設計，尚未經過品牌確認。

## 最後同步時間

2026-11-12 13:00（由 `/repo-update update agent-monitor` 同步）
