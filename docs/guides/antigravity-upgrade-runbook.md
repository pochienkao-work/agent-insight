# 上線手冊：Antigravity 獨立來源與 Agent 詳細動作

| 欄位 | 內容 |
|------|------|
| 版本 | 1.0 |
| 日期 | 2026-12-03 |
| 依據 | 需求 `antigravity-source-20261203`（spec v1.0）、開發計畫同名目錄 |
| 責任人 | **待指派** |
| 核准 | **待核准** |
| 適用對象 | 資料庫管理者、版本發佈負責人、資安／人資／法務窗口 |
| 修訂摘要 | 建立初版 |

## 1. 本次變更

| 項目 | 內容 |
|------|------|
| 新來源 | Antigravity（含 Antigravity IDE）由「Gemini」獨立出來，取得 model、token、費用 |
| 歷史資料 | 既有以 `gemini` 寫入的 Antigravity 紀錄**改歸屬**；Gemini 的歷史統計會隨之減少 |
| 子 Agent | 子對話獨立列出；其指示不算提問，且不列入協作教練的行為指標與分數 |
| 新收集資料 | 所有來源的指令與工具參數（移除檔案內容、遮罩、限 2,000 字元；不存執行結果；只記上線後的紀錄；保存 180 天可調整） |
| Web | 管理者維護單價、單價對應與保存期限 |
| 資料庫 | AgentMonitor migration `008`、`009`；Web migration `013` |

## 2. 上線前檢查清單

未全部完成不得上線。負責人與時程須由專案負責人指定。

| # | 事項 | 負責人 | 完成日 |
|---|------|--------|--------|
| 1 | 資安確認指令收集範圍、遮罩限制（第 7 節）、存取角色（目前沿用 `admin`） | 待指派（資安） | |
| 2 | 向被收集的使用者告知：收集內容、目的、保存期限、可檢視者、不作為單獨考核或懲處依據 | 待指派（人資／法務） | |
| 3 | 確認管理者檢視他人詳細動作的稽核（`coach_access_log` 的 `session_detail_view`）由誰覆核 | 待指派 | |
| 4 | 版號遞增並 `pnpm release` 產生安裝檔（本次**未封裝**） | 待指派（發佈） | |
| 5 | 資料庫完整備份並確認可還原 | 待指派（DBA） | |
| 6 | 通知各電腦使用者升級時程 | 待指派 | |

## 3. 升級前必讀

- **舊版 AgentMonitor 遇到升級後的資料庫會降為唯讀**（重新啟動或重新連線後），停止寫入。升級該電腦後依掃描進度補收，前提是來源紀錄檔仍在。
- 升級資料庫時仍在執行中的舊版，在重新啟動前可能繼續把 Antigravity 寫成 `gemini`；該電腦升級後第一次掃描會再次改歸屬本人資料。
- 設定為本機資料庫（`localhost`／`127.0.0.1`）且 migration 模式為 `auto` 的電腦，**安裝新版後第一次啟動就會自動升級該資料庫**。本機以 Docker 部署的 Web 資料庫（`127.0.0.1:5434`）屬於這種情況：安裝新版前先完成備份。
- 目前狀態（2026-12-03）：只有開發庫 `127.0.0.1:5433` 已套用 `008`、`009`、`013`；`127.0.0.1:5434` 與其他共用／正式庫**尚未套用**。

## 4. 升級步驟

以 Docker 部署（`apps/agent-monitor-web`）為例；其他主機請替換連線方式。

1. **備份**
   ```powershell
   docker compose exec -T db pg_dump -U postgres -Fc -f /tmp/am-before-009.dump agent_monitor
   docker compose cp db:/tmp/am-before-009.dump .\am-before-009.dump
   ```
   備份含對話全文，須依機敏資料保管。
2. **記錄升級前筆數**（供對帳）
   ```sql
   SELECT source, count(*) FROM session GROUP BY 1 ORDER BY 1;
   SELECT (SELECT count(*) FROM session) s, (SELECT count(*) FROM message) m, (SELECT count(*) FROM tool_call) t, (SELECT count(*) FROM message_part) p;
   ```
3. **升級 `public`（`008`、`009`）**：由管理者以新版 AgentMonitor 連線，設定檔 `database.migrate` 為 `auto` 並填管理帳密，啟動一次。
   注意：升級程式會依該設定檔的 `database.user`／`password` 重設應用帳號密碼，須與其他使用者使用的一致。
4. **授權 Web 角色**（既有部署必做；全新資料卷由初始化腳本處理）
   ```powershell
   Get-Content -Raw .\db\grant-antigravity-detail.sql | docker compose exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d agent_monitor -v app_user=amw_app
   ```
5. **重建 Web 映像**：`docker compose up -d --build`。後端啟動時套用 `013`（遞增協作教練規則版本；新舊月度快照不可直接比較，排程可能以新版本補建上個月快照）。
   以 `docker compose exec backend python -m app.migrate status` 確認沒有 pending。
6. **各電腦安裝新版 AgentMonitor**。第一次掃描會重讀已匯入的 Antigravity 檔案補上 model／token。需要子 Agent 的派工內容或尚未匯入的歷史時，於「設定 → 匯入歷史資料」勾選 Antigravity（指令與參數不回補）。
7. **設定單價對應**：Web「模型單價與保存期限」頁，為沒有公開單價的模型指定估算對象。未指定者費用顯示「—」。

## 5. 升級後驗證

| 檢查 | 方法 | 預期 |
|------|------|------|
| 版本 | `SELECT version FROM schema_migrations ORDER BY 1` | 含 `008_antigravity_source`、`009_tool_detail_and_pricing` |
| 筆數 | 重跑步驟 2 | 僅升級資料庫時總筆數不變；`gemini` 減少量等於 `antigravity` 增加量 |
| 殘留 | `SELECT count(*) FROM session s WHERE source='gemini' AND EXISTS (SELECT 1 FROM message m WHERE m.session_id=s.session_id AND m.external_id ~ '^step-[0-9]+$')` | 0（仍有舊版在寫入時可能非 0） |
| 不回補 | 抽查升級前時間的 `tool_call.input_text` | 全為 NULL |
| Web 權限 | 開啟「模型單價與保存期限」頁 | 可編輯，無權限警告 |
| 抽查機密 | 抽樣檢視新寫入的指令 | 無明文密碼、金鑰、檔案內容 |

## 6. 回復方式

`008` 會改寫歷史資料的來源，且舊版程式在升級後的資料庫只能唯讀。需要回復時：停止寫入端 → 以步驟 1 的備份還原資料庫 → 重新部署舊版 Web 映像與舊版 AgentMonitor。還原會遺失備份之後寫入的資料（AgentMonitor 可從仍存在的本機紀錄檔重新匯入）。

## 7. 已知限制（須向資安與使用者揭露）

- 遮罩只能擋下已知樣式。位置參數或自然語言中的密碼、未知格式金鑰、姓名、客戶資料、內部主機名稱與 IP，可能留在指令文字中。
- 以 `echo`、`python -c` 等方式嵌在指令中的檔案內容無法辨識。
- 讀取網址、網路搜尋類工具的網址與查詢字串會保存；僅瀏覽器操作類工具不存輸入。
- 檔案路徑不遮罩。
- 縮短保存期限後的清除無法復原；清除由 AgentMonitor 掃描與 Web 排程執行，兩者都停止時不會清除（查詢端仍不顯示過期內容）。備份檔不受清除影響。
- Antigravity 的 model／token 欄位語意未經官方或畫面比對（未驗證）；桌面程式、CLI 沒有樣本（未驗證）。
