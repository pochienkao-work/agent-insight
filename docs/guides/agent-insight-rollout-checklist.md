# AgentInsight 上線部署與合規檢核清單

| 欄位 | 內容 |
|------|------|
| 版本 | 1.0 |
| 日期 | 2026-12-31 |
| 依據 | 需求 `.runtime/req-analyst/agent-insight-20261231/spec.md`、計畫 `.runtime/dev-pilot/agent-insight-20261231/` |
| 責任人 | 待指派 |
| 核准 | 待資安／法務／人資簽核（第 1 節） |

正式環境尚未執行本清單任何一項。開發環境的驗證結果見計畫目錄的 `step-007`～`step-009-output.md`。

## 1. 合規簽核（未完成不得上線）

送簽文件（草稿）：[簽核說明](agent-insight-signoff.md)、[使用者告知暨同意書](agent-insight-user-notice.md)。

| 項目 | 需告知與確認的內容 | 簽核單位 | 簽核人／日期 |
|------|--------------------|----------|--------------|
| 對話內容上報 | 提問、Agent 回覆、工具名稱、檔案路徑、遮罩後的指令與參數會上傳到公司資料庫 | 資安、法務、人資 | |
| 初次全量匯入 | 第一次啟動即匯入本機既有全部對話文字與用量；180 天內的歷史指令參數（`input_text`）一併收集並上報。AgentMonitor 原本不回補，資料庫中既有的空欄位會被補上 | 資安、法務、人資 | |
| 保存工具執行結果 | 使用者可自行開啟（預設關閉）。可能含檔案內容、金鑰與個資，遮罩無法保證完全偵測。僅存本機、不上報 | 資安、法務、人資 | |
| 保存 Agent thinking | 同上（預設關閉、僅存本機） | 資安、法務、人資 | |
| 使用限制 | 資料不得單獨作為懲處或績效考核依據；不得作為 LLM 輸入或行為證據 | 人資 | |
| 告知方式 | 使用者告知文件、取得同意的方式、查詢與刪除的聯絡窗口 | 人資、法務 | |

另須確認：

- 保存期限 180 天只清除指令參數、執行結果與 thinking 的內容；對話文字與用量不會自動刪除。
- 管理者檢視他人紀錄的權限與稽核，依 AgentMonitorWeb 既有規則。

## 2. 正式資料庫（由資料庫管理者執行）

1. 備份資料庫。
2. 確認 `public` schema 的 AgentMonitor migration 已套用到 009（本功能不新增 migration）。
3. 建立最小權限角色 `amw_ingest`。密碼至少 12 字元，由環境變數提供，不寫入指令列或檔案。需要 psql 15 以上。在 `apps/agent-monitor-web` 執行（bash）：
   ```bash
   read -rs AMW_INGEST_DB_PASSWORD && export AMW_INGEST_DB_PASSWORD
   docker compose exec -T -e AMW_INGEST_DB_PASSWORD db \
     psql -U postgres -d agent_monitor -v ON_ERROR_STOP=1 < ingest/sql/create_ingest_role.sql
   ```
   非 Docker 的資料庫改用 `psql -v ON_ERROR_STOP=1 -d agent_monitor -f ingest/sql/create_ingest_role.sql`。
4. 驗證權限（應依序為 `t`、`f`、`f`）：
   ```sql
   SELECT has_table_privilege('amw_ingest','public.message','INSERT'),
          has_table_privilege('amw_ingest','public.message','DELETE'),
          has_schema_privilege('amw_ingest','web','USAGE');
   ```

`docker compose exec` 這個寫法尚未在正式環境實測；角色腳本本身已在一次性開發資料庫驗證。

## 3. Ingest Service

首次啟動可用腳本完成第 2 節步驟 3、本節步驟 1～3 與第 5 節配發（PowerShell 7，db 容器須已執行，可重複執行）：`pwsh apps/agent-monitor-web/ingest/first-start.ps1`。備份與權限驗證仍須手動執行。

1. `.env` 設定 `AMW_INGEST_DB_PASSWORD`（與上一步相同）與 `INGEST_PORT`（預設 9091）。
2. 建立 `ingest/secrets/`（不進版控），限制只有部署帳號可讀寫；容器內以非 root 帳號讀取，Linux 主機須確認讀得到 `tokens.json`。
3. 啟動與檢查：
   ```bash
   docker compose --profile ingest up -d --build ingest
   curl http://127.0.0.1:9091/api/ingest/health                                       # {"status":"ok"}
   curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:9091/api/ingest/pricing  # 401
   ```

## 4. HTTPS 反向代理

服務只綁 `127.0.0.1`，對外一律經 HTTPS。AgentInsight 拒絕非本機的 `http://` 網址。nginx 範例（未實測）：

```nginx
server {
    listen 443 ssl;
    server_name ingest.example.internal;
    ssl_certificate     /etc/nginx/tls/ingest.crt;
    ssl_certificate_key /etc/nginx/tls/ingest.key;

    location /api/ingest/ {
        client_max_body_size 11m;   # 服務上限 10 MB；nginx 預設 1 MB 會造成 413
        limit_req zone=ingest burst=20 nodelay;
        proxy_pass http://127.0.0.1:9091;
        proxy_set_header Host $host;
    }
}
# http 區塊內：limit_req_zone $binary_remote_addr zone=ingest:10m rate=10r/s;
```

- 服務本身沒有流量限制，需由代理層處理。上述速率未經壓力測試；首次全量匯入會連續送出請求，收到 503 時用戶端會退避重試。
- 不要在代理日誌記錄 `Authorization` 標頭或請求內容。
- 憑證須受使用者電腦信任（企業 CA 或公開 CA）。

## 5. 配發 Token 與設定檔（每位使用者一份）

**建議用配發腳本**（一次完成下列步驟 2～4），在 `apps/agent-monitor-web/ingest` 執行：

```bash
python provision.py --base-url https://ingest.example.internal --hostname <電腦名稱> --os-user <帳號>
python provision.py --base-url https://ingest.example.internal --csv users.csv   # 批次，標題列 hostname,osUser
```

- 管理者密碼（至少 12 字元）互動輸入，或由環境變數 `AGENT_INSIGHT_ADMIN_PW` 提供；**沒有預設密碼**。
- 產出在 `secrets/provisioned/<電腦名稱>_<帳號>/config.json`（含明文 Token）。交付到使用者的 `%APPDATA%\AgentInsight\config.json` 後刪除副本。
- 以容器部署 Ingest 時，須在能寫入 `ingest/secrets/tokens.json` 的主機上執行。

以下為手動步驟：

1. 取得使用者電腦的電腦名稱與 Windows 帳號：以 App「使用者 → 基本資料」顯示值為準，或用 `[System.Net.Dns]::GetHostName()`、`$env:USERNAME`（不要用 `$env:COMPUTERNAME`，會轉大寫並截為 15 字元）。服務端區分大小寫。
2. 配發 Token（明文只顯示一次，服務端只存雜湊，不需重啟服務）：
   ```bash
   python ingest/issue_token.py --tokens ingest/secrets/tokens.json --hostname <電腦名稱> --os-user <帳號> --days 365
   ```
3. 產生管理者密碼雜湊（PowerShell 7，密碼不出現在指令列）：
   ```powershell
   $env:AI_ADMIN_PW = Read-Host -MaskInput '管理者密碼'
   node -e 'const c=require("crypto"),s=c.randomBytes(16);console.log(["scrypt",s.toString("hex"),c.scryptSync(process.env.AI_ADMIN_PW,s,32).toString("hex")].join("$"))'
   Remove-Item Env:AI_ADMIN_PW
   ```
4. 在使用者電腦建立 `%APPDATA%\AgentInsight\config.json`：
   ```json
   {
     "ingest": { "baseUrl": "https://ingest.example.internal", "apiToken": "<配發的 Token>" },
     "admin": { "passwordHash": "<上一步的輸出>" },
     "scan": { "intervalMinutes": 10 }
   }
   ```
5. 以安全管道傳遞；設定檔含明文 Token，檔案權限限使用者本人與系統管理者。
6. 撤銷：刪除 `tokens.json` 內該筆紀錄即可，用戶端下次上報會停止採集並提示。
7. 到期前重新配發；Token 與電腦、帳號綁定，換電腦須重發。

## 6. 安裝檔

- 建置：`apps/agent-insight` 執行 `pnpm install`、`pnpm dist`（NSIS）。2026-12-31 已建置出安裝檔，**尚未做安裝測試**，上線前須完成安裝、啟動、解除安裝測試（程序與檢查項目見 `apps/agent-insight/README.md`〈打包安裝檔〉）。
- 安裝檔未簽章；是否需要程式碼簽章由資安決定。
- 沒有開機自動啟動與自動更新功能。
- 使用者電腦需有 WebView2 Runtime。

## 7. 上線前驗證

| 項目 | 通過條件 |
|------|----------|
| 系統匣 | 顯示／隱藏、立即掃描、退出可操作（尚未驗證過） |
| 啟動閘門 | 無設定檔時停止採集；正確設定後正常 |
| 上報 | 待送筆數歸零，資料庫可查到該電腦資料 |
| 並存 | 與 AgentMonitor 同時執行，資料庫筆數不重複 |
| 遮罩抽樣 | 抽查上報內容沒有金鑰、密碼、個資（目前僅合成樣本驗證） |

## 8. 停用與回復

1. 停止 `ingest` 容器，或刪除 Token。
2. 使用者端解除安裝；本機資料在 `%APPDATA%\AgentInsight\` 與 `%LOCALAPPDATA%\AgentInsight\`。解除安裝時勾選「刪除應用程式資料」會一併刪除，是否勾選依保存政策。
3. 已寫入 `public` 的資料不會自動移除；要刪除須依資料刪除流程另行處理（`amw_ingest` 無刪除權限）。
