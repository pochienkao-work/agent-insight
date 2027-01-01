# AgentInsight 架構文件

| 欄位 | 內容 |
|------|------|
| 版本 | 1.0 |
| 日期 | 2026-12-31 |
| 依據 | 需求規格書 `.runtime/req-analyst/agent-insight-20261231/spec.md` v1.0、開發計畫 `agent-insight-20261231` |
| 責任人 | 待指派 |

## 1. 元件與資料流

```
Agent 紀錄檔 → 解析器 → 清理（移除內容 → 遮罩 → 限長）→ SQLite（同一交易寫 outbox）
                                                          │
Vue 3 介面 ← Tauri command ← 查詢層 ←──────────────────────┤
                                                          ↓
                    上報 Worker → Ingest Service → PostgreSQL public
                    單價同步器 ← GET /api/ingest/pricing
```

## 2. 設計決定

| ID | 決定 |
|----|------|
| D1 | SQLite 使用 `rusqlite`（`bundled`、WAL、foreign_keys=ON） |
| D2 | Ingest Service：`apps/agent-monitor-web/ingest/`，Python 3.12 + FastAPI + psycopg |
| D3 | DB 角色 `amw_ingest`；API Token 以 SHA-256 雜湊存於服務端，綁定 `(hostname, os_user)` |
| D4 | 開發期使用 `127.0.0.1` 的 mock／開發版 Ingest；非 localhost 只允許 HTTPS |
| D5 | Rust stable（MSVC）＋ VS C++ Build Tools ＋ WebView2 |

## 3. 與 AgentMonitor 並存

| 項目 | AgentInsight |
|------|--------------|
| Bundle identifier | `com.agentinsight.desktop` |
| 產品名稱／執行檔 | `AgentInsight` |
| 設定檔 | `%APPDATA%\AgentInsight\config.json`（環境變數 `AGENT_INSIGHT_CONFIG` 可覆寫） |
| 資料庫 | `%LOCALAPPDATA%\AgentInsight\agentinsight.db`（`AGENT_INSIGHT_DATA_DIR` 可覆寫） |
| 單一執行個體 | `tauri-plugin-single-instance`（以 identifier 區分） |

## 4. 設定檔與啟動驗證

```json
{
  "ingest": { "baseUrl": "https://ingest.example.internal", "apiToken": "<由管理者配發>" },
  "admin": { "passwordHash": "scrypt$<salt hex>$<hash hex>" },
  "scan": { "intervalMinutes": 10, "projectsDir": "", "codexDir": "", "geminiDir": "", "antigravityDir": "", "copilotDir": "" }
}
```

- `ingest.baseUrl`、`ingest.apiToken`、`admin.passwordHash` 皆必填。**不內建預設管理者密碼**（與 AgentMonitor 不同，避免程式內含憑證）。
- 雜湊格式沿用 AgentMonitor（scrypt，N=16384、r=8、p=1、32 bytes）；連續 5 次失敗鎖定 30 秒。
- `http://` 僅限 `localhost`、`127.0.0.1`、`::1`。
- 明文 Token 不寫入日誌、SQLite 或介面；SQLite 只記 `sha256(baseUrl + token)` 指紋。

| 狀態 | 條件 | 採集 | 上報 |
|------|------|------|------|
| `unconfigured` | 缺設定檔、欄位不完整、網址不符 HTTPS 規則 | 阻擋 | 停止 |
| `token_invalid` | Ingest 回 401／403 | 阻擋 | 停止 |
| `unverified` | 此組網址＋Token 從未驗證成功且目前連不上 | 阻擋 | 重試驗證 |
| `ready` | 驗證成功 | 執行 | 執行 |
| `offline` | 曾驗證成功，目前連不上 | 執行 | 佇列待送 |

> `unverified` 是本文件的保守解讀：規格要求「設定有效但斷線」維持離線容錯，而「有效」必須至少被服務端確認過一次，否則任意字串的 Token 都能啟動採集。

## 5. 本機 SQLite schema

時間一律以 UTC ISO 8601 文字（`YYYY-MM-DDTHH:MM:SS.sssZ`）儲存。`NULL` 代表缺資料，不以 0 代替。

| 資料表 | 主要欄位 | 唯一鍵 |
|--------|----------|--------|
| `schema_migrations` | version、applied_at | version |
| `project` | id、hostname、os_user、source、folder_key、display_path | (hostname, os_user, source, folder_key) |
| `session` | session_id、project_id、title、title_origin、first_ts、last_ts、source、is_subagent、parent_session_id、agent_name；**本機**：category、category_confidence、category_method、category_locked | session_id |
| `message` | id、session_id、external_id、role、ts、model、skill、request_id、command、sidechain、source；**本機**：thinking_state | (session_id, external_id) |
| `message_part` | message_id、line_uuid、content | (message_id, line_uuid) |
| `usage` | message_id、input／output／cache_creation／cache_read tokens | message_id |
| `tool_call` | tool_use_id、message_id、name、file_path、skill_name、action_kind、input_text | tool_use_id |
| `tool_result`（本機） | tool_use_id、content、truncated、is_error、captured_at | tool_use_id |
| `thinking`（本機） | message_id、line_uuid、content、truncated | (message_id, line_uuid) |
| `outbox` | entity（session／message）、entity_id、dirty_seq、attempts、next_attempt_at、last_error、sent_at（不存 payload，送出時才由 public 相容欄位組出） | (entity, entity_id) |
| `model_price_cache`、`model_alias_cache` | 同 `public` 欄位 | — |
| `scan_state` | file_path、source、size_bytes、byte_offset、mtime_ms、last_scan_at、last_error | file_path |
| `app_setting` | key、value | key |
| `retention_setting` | id=1、detail_days（預設 180） | id |

- 工具結果與 thinking 另立資料表：`outbox` 的產生程式不讀取這兩張表與 `session.category*`，以結構隔離避免誤送。
- `thinking_state`：`NULL`＝啟用前或未開啟；`not_provided`＝來源未提供可讀內容；`captured`＝已保存；`expired`＝到期清除。
- 關鍵字搜尋：FTS5 `trigram`；少於 3 個字元的查詢改用 `LIKE`。
- 保存期限：`tool_call.input_text`、`tool_result.content`、`thinking.content` 依 `detail_days` 清除內容，保留事件列。

## 6. Ingest API 契約（schemaVersion 1）

驗證：`Authorization: Bearer <token>`。

### `GET /api/ingest/health`
不需驗證。回 `{"status":"ok"}`。

### `GET /api/ingest/pricing`

```json
{ "version": "<內容雜湊>", "generatedAt": "...",
  "prices": [{ "model": "", "inputPerMtok": "0", "outputPerMtok": "0", "cacheWritePerMtok": "0", "cacheReadPerMtok": "0", "currency": "USD", "effectiveFrom": "" }],
  "aliases": [{ "model": "", "pricedAs": null, "effectiveFrom": "" }],
  "retention": { "detailDays": 180 } }
```

### `POST /api/ingest/batch`

```json
{ "schemaVersion": 1, "hostname": "", "osUser": "",
  "projects": [{ "source": "", "folderKey": "", "displayPath": null }],
  "sessions": [{ "sessionId": "", "source": "", "folderKey": "", "title": null, "titleOrigin": null, "firstTs": null, "lastTs": null, "isSubagent": false, "parentSessionId": null, "agentName": null }],
  "messages": [{ "sessionId": "", "externalId": "", "role": "user", "ts": "", "model": null, "skill": null, "requestId": null, "command": null, "sidechain": false, "source": "",
    "usage": null,
    "parts": [{ "lineUuid": "", "content": "" }],
    "toolCalls": [{ "toolUseId": "", "name": "", "filePath": null, "skillName": null, "actionKind": null, "inputText": null }] }] }
```

`usage` 為 `{ "input", "output", "cacheCreation", "cacheRead" }` 或 `null`。成功回 `{ "accepted": <訊息數> }`。批次內 `messages` 參照的 session、`sessions` 參照的專案必須一併附上。

| 回應 | 意義 | 用戶端處理 |
|------|------|------------|
| 200 | 已寫入（含重複） | 標記完成 |
| 401 | Token 無效或過期 | 進入 `token_invalid` |
| 403 | 身分與 Token 綁定不符 | 進入 `token_invalid`（按「重新驗證」或更換設定前不解除） |
| 409 | 資料屬於其他使用者或電腦 | 擱置該 session，隔一天再試，不影響其他資料 |
| 413 | 批次過大 | 拆小重送；單筆仍超過時只擱置該筆訊息，隔一天再試 |
| 422 | 格式錯誤或含未知欄位（含本機專用欄位） | 記錄錯誤、不無限重試 |
| 5xx／連線失敗 | 暫時性 | 指數退避 5 秒起、上限 15 分鐘 |

規則：
- 上限：每批 500 則訊息、10 MB。用戶端一次請求只送一個 session。
- 未知欄位一律拒絕（`extra="forbid"`）。
- 每批一個交易；衝突處理與 AgentMonitor `ingest.ts` 相同（含 Antigravity 用量取較大值）。
- 既有 `session`／`message`／`tool_call` 若屬於其他 `(hostname, os_user)`，回 409，避免以他人的識別鍵改寫資料。
- 早於 `retention_setting.detail_days` 的 `inputText` 由服務端丟棄，避免把已清除的內容寫回。

## 7. 解析與去重口徑

沿用 AgentMonitor，改以 Rust 重寫（不引用其程式）：

| 來源 | folder_key | external_id | tool_use_id |
|------|-----------|-------------|-------------|
| claude-code | `projects` 下第一層資料夾 | 提問＝line `uuid`；回應＝`message.id` | `tool_use.id` |
| codex | cwd 非英數字元換成 `-` | `<rid>:<ordinal>` | `<rid>:<call_id>` |
| gemini | 專案資料夾名 | 訊息 `id` | `<sid>:<call id>` |
| antigravity | cwd 目錄名或 `antigravity` | `step-<index>` | `<sid>:step-<index>:<n>` |
| copilot | workspaceStorage hash | `<requestId>:q`／`:a` | `<requestId>:<toolCallId>` |

身分：`os_user` 取 Windows 帳號、`hostname` 取電腦名稱，須與 Node `os.userInfo()`／`os.hostname()` 一致（開發機對帳已確認）。

檔案處理順序：同一專案的顯示路徑取自第一個處理到的檔案，列舉結果依近似 `localeCompare` 的順序排序（主 Session 檔在子 Agent 目錄之前）。

遮罩：AgentMonitor 只在共用資料庫遮罩；AgentInsight **一律遮罩**。兩 App 並存時，PostgreSQL 以先寫入者的內容為準。

## 8. 五來源欄位實測（2026-12-31，單一開發機，唯讀）

只統計欄位名稱與次數，未輸出任何內容。

| 來源 | 樣本 | 工具執行結果 | thinking | 判定 |
|------|------|--------------|----------|------|
| Claude Code | 518 檔 | `user` 行 `content[].tool_result`（24,258 區塊，以 `tool_use_id` 對應，含 `is_error`）；`content` 為字串或陣列 | `thinking` 區塊 14,472 個，僅 892 個（6.2%）有文字 | 已驗證；空白者顯示「無資料」 |
| Codex | 172 檔（169 為 `.zst`） | `function_call_output`、`custom_tool_call_output`（`call_id` 對應；32 筆缺 `call_id` 無法對應）；`output` 為字串或陣列 | `reasoning` 4,974 筆全部僅有 `encrypted_content` | 結果已驗證；thinking **不提供可讀內容** |
| Antigravity | 292 個對話（desktop 144、IDE 140、CLI 8） | 無呼叫 ID；結果為其後的 `source=MODEL` 步驟，依順序配對（17,939 筆可配對，117 組缺結果，32 步驟無對應呼叫） | `thinking` 欄位 4,797 步驟有文字（285 檔） | thinking 已驗證；結果配對為**推斷** |
| Gemini CLI | 26 檔 | 僅有 `user` 訊息 | 同左 | **未驗證** |
| Copilot | 22 檔 | `requests` 全為空 | 同左 | **未驗證** |

其他觀察（待確認）：
- Antigravity transcript 部分步驟已含 `model`、`input_tokens`、`output_tokens`、`cache_read_tokens`，AgentMonitor 未使用（改讀 `.db`）。為維持兩 App 數字一致，本版仍讀 `.db`。
- Claude 紀錄出現 `api-request-blob` 類型的行，AgentMonitor 忽略；本版同樣忽略。
- 上述統計只代表本機目前版本的紀錄格式。

## 9. 功能對照清單

| AgentMonitor 功能 | 階段 | AgentInsight |
|-------------------|------|--------------|
| 系統匣常駐、立即掃描、退出 | 1 | 相同 |
| 定時增量掃描 | 1 | 相同；首次直接全量匯入（不建基準線） |
| 今日總覽（提問數、token、費用、來源占比） | 1 | 相同口徑 |
| 各 Agent 解析、SKILL 偵測、動作分類、子 Agent | 1–2 | 相同 |
| 遮罩、工具參數清理、到期清除 | 1–2 | 相同規則；一律遮罩 |
| 提問歷史、Session 產出 | 2 | 合併為「對話紀錄」 |
| 專案統計、SKILL 與時段 | 2 | 相同口徑 |
| 設定頁（管理者密碼） | 2 | 保存設定、連線與同步狀態 |
| 手動匯入歷史 | 1 | 「重新掃描全部」（冪等） |
| 來源缺口提示 | 2 | 相同 |
| 專案與任務類別 | 3 | 新增 |
| 資料庫連線設定、歷史搬移 | — | 不提供（改用 Ingest） |
| 模型單價維護 | — | 不提供（唯讀同步） |

## 10. 風險

| 風險 | 處理 |
|------|------|
| Rust `regex` 不支援 lookbehind，遮罩樣式須改寫 | 使用 `fancy-regex`，以對照測試確認行為一致 |
| 初次匯入會上報 180 天內的工具參數；AgentMonitor 原本不回補，PostgreSQL 既有 `NULL` 欄位會被補上 | 規格已確認；列入上線前資安／法務／人資檢核 |
| Repo 非 git，無法用 diff 守護範圍 | 以 `baseline-sha256.txt` 比對 |
