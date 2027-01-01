# 共用資料庫建置與部署

本文說明如何建立 agent-monitor 的共用 PostgreSQL 資料庫，並讓多台電腦的 App 連線使用。

SQL 檔位於 [docs/commands/](../commands/)：

| 順序 | 檔案 | 用途 |
|---|---|---|
| 1 | `agent-monitor-db-schema.sql` | extension、資料表、索引、外鍵，並標記 migration 001~006 已套用 |
| 2 | `agent-monitor-db-seed-model-price.sql` | 預設模型單價 33 筆（與 app-role 無相依，可互換順序） |
| 3 | `agent-monitor-db-app-role.sql` | 建立低權限帳號 `cm_app` 並授權 |

三個檔案都可重複執行（`IF NOT EXISTS` / `ON CONFLICT`）。

## 前置條件

- PostgreSQL 17（其他版本未驗證），需啟用 `pg_trgm`（官方映像檔已內建）。
- 一個管理帳號：可 `CREATE DATABASE`、`CREATE EXTENSION`、`CREATE ROLE`。
- 各使用者電腦能連到資料庫主機與連接埠。

## 步驟一：啟動資料庫

**方式 A：docker（開發用）**

[apps/agent-monitor/docker-compose.yml](../../apps/agent-monitor/docker-compose.yml) 會啟動容器 `agent-monitor-db`，只綁 `127.0.0.1:5433`，並自動建立資料庫 `agent_monitor` 與管理帳號 `cm_admin`。

```powershell
cd apps/agent-monitor
$env:CM_ADMIN_PASSWORD = '<管理帳號密碼>'   # 未設定時使用開發用假值 dev-admin-change-me
docker compose up -d
```

> 要讓其他電腦連線，需把 compose 內的 `127.0.0.1:5433:5432` 改成對外位址（如 `0.0.0.0:5433:5432`），並開放防火牆。共用環境請務必改用強密碼。

**方式 B：既有的 PostgreSQL 伺服器**

先自行建立資料庫（SQL 檔不含 `CREATE DATABASE`）：

```bash
psql -h <host> -p <port> -U <admin> -d postgres -c "CREATE DATABASE agent_monitor"
```

## 步驟二：套用 SQL（依序）

### 對 docker 容器

```powershell
cd docs/commands
docker exec -i agent-monitor-db psql -U cm_admin -d agent_monitor -v ON_ERROR_STOP=1 < agent-monitor-db-schema.sql
docker exec -i agent-monitor-db psql -U cm_admin -d agent_monitor -v ON_ERROR_STOP=1 < agent-monitor-db-seed-model-price.sql
docker exec -i agent-monitor-db psql -U cm_admin -d agent_monitor -v ON_ERROR_STOP=1 < agent-monitor-db-app-role.sql
```

PowerShell 的 `<` 重新導向不可用時，改用 Git Bash 執行上述指令，或改用 `Get-Content <檔案> -Raw | docker exec -i ...`。

### 對遠端 / 一般 PostgreSQL

```bash
cd docs/commands
psql -h <host> -p <port> -U <admin> -d agent_monitor -v ON_ERROR_STOP=1 -f agent-monitor-db-schema.sql
psql -h <host> -p <port> -U <admin> -d agent_monitor -v ON_ERROR_STOP=1 -f agent-monitor-db-seed-model-price.sql
psql -h <host> -p <port> -U <admin> -d agent_monitor -v ON_ERROR_STOP=1 -f agent-monitor-db-app-role.sql
```

**執行前先修改 `agent-monitor-db-app-role.sql` 的密碼**（預設 `change-me`）。

## 步驟三：驗證

```bash
# 應有 10 張資料表
psql -h <host> -p <port> -U <admin> -d agent_monitor -c "\dt public.*"
# 應有 001~006 六筆
psql -h <host> -p <port> -U <admin> -d agent_monitor -c "SELECT version FROM schema_migrations ORDER BY 1"
# 應為 33
psql -h <host> -p <port> -U <admin> -d agent_monitor -c "SELECT count(*) FROM model_price"
# 低權限帳號可讀寫資料、不可建表
psql -h <host> -p <port> -U cm_app -d agent_monitor -c "SELECT count(*) FROM project"
```

## 步驟四：設定 App 連線

App 讀取 `%APPDATA%\AgentMonitor\config.json`（可用環境變數 `AGENT_MONITOR_CONFIG` 指定其他路徑）。範例：

```json
{
  "database": {
    "host": "<資料庫主機>",
    "port": 5433,
    "database": "agent_monitor",
    "user": "cm_app",
    "password": "<cm_app 的密碼>",
    "adminUser": "cm_admin",
    "adminPassword": "<管理帳號密碼>",
    "migrate": "never"
  }
}
```

- `user` / `password` 對應 `agent-monitor-db-app-role.sql` 建立的帳號與密碼，兩邊必須一致。
- `migrate`：共用資料庫預設為 `never`，App 啟動時只檢查版本，不改結構；本機資料庫預設為 `auto`。
- 共用庫的使用者可不填 `adminUser` / `adminPassword`；只有需要由 App 升級結構時才需要管理帳號。
- 設定檔含密碼，不要放進版控。

## 資料隔離

每筆資料都帶有 `source`（來源 Agent）、`os_user`（Windows 帳號）、`hostname`（電腦名稱），不同人、不同電腦的相同路徑不會互相覆蓋。`app_setting.scope` 為 `global` 的設定全員共用，`<電腦>/<帳號>` 為個人設定。

## 後續升級

新增 migration（`apps/agent-monitor/src/main/db/migrations/` 下的新 `.sql`）後，共用庫需由管理者手動處理：

1. 以管理帳號在共用庫執行新的 migration SQL。
2. 在 `schema_migrations` 補一筆對應的 `version`（檔名去掉 `.sql`）。
3. 若新增了資料表，重新執行 `agent-monitor-db-app-role.sql` 補上授權。
4. 同步更新 `docs/commands/` 的 SQL 檔，讓新建的庫與現況一致。

## 疑難排解

| 現象 | 原因與處理 |
|---|---|
| App 啟動出現 `migration 001_init 失敗`，提示資料表已存在 | `schema_migrations` 沒有紀錄；重跑 `agent-monitor-db-schema.sql` 補上 |
| `password authentication failed for user "cm_app"` | config.json 密碼與 app-role.sql 設定的不一致；用 `ALTER ROLE cm_app PASSWORD '...'` 修改 |
| `permission denied for table ...` | 資料表建立後未授權；重跑 `agent-monitor-db-app-role.sql` |
| 連線逾時 / `ECONNREFUSED` | 主機位址、連接埠、防火牆，或 docker 只綁了 `127.0.0.1` |
| `extension "pg_trgm" is not available` | 伺服器未安裝 contrib 套件；安裝 `postgresql-contrib` 後重跑 |
