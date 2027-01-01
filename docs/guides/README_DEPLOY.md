# AgentMonitor 建置、安裝與 AgentMonitorWeb 部署指南

本文涵蓋兩個部分：

1. **AgentMonitorWeb（網站）**：把 `apps/agent-monitor-web` 目前版本部署到 Docker，順序為：**先在本機（Windows）測試部署與升級，驗證通過後，再部署／更新到 Server**（第一～十三章）。
2. **AgentMonitor（桌面程式）**：把 `apps/agent-monitor`（Electron）建置成 Windows 安裝檔，並安裝到使用者電腦（第十四～十八章）。

> 範圍：Web 以 `docker compose` 一次部署 frontend（nginx）、backend（FastAPI）、db（PostgreSQL 17）三個服務。開發環境啟動見 [apps/agent-monitor-web/README.md](../../apps/agent-monitor-web/README.md)；桌面程式的開發環境與功能說明見 [apps/agent-monitor/README.md](../../apps/agent-monitor/README.md)；AgentMonitor 共用資料庫另有 [README_DB.md](README_DB.md)。

## 目錄

| 篇 | 章 | 內容 |
|----|----|------|
| 概觀 | 一、二 | 架構與重點觀念、整體流程 |
| 本機（Windows） | 三、四 | 本機全新部署測試、本機升級演練 |
| Server | 五～八 | 前置條件、首次部署、離線部署、更新版本 |
| 維運 | 九～十三 | 備份還原、回復、日常指令、常見問題、HTTPS |
| 桌面程式 AgentMonitor | 十四～十八 | 建置安裝檔、發佈新版、使用者電腦安裝、升級與解除安裝、封裝疑難排解 |
| 其他 | 十九 | 尚未確認事項 |

---

# 概觀

## 一、架構與重點觀念

```text
瀏覽器 ──► [frontend: nginx :80 → 對外 WEB_PORT(9090)]
                 │ /api/*  反向代理
                 ▼
           [backend: FastAPI :8000（僅 compose 內網）]
                 │
                 ▼
           [db: PostgreSQL 17（volume: amw-pgdata；對外只綁 127.0.0.1:DB_PORT）]
```

| 觀念 | 說明 |
|------|------|
| 資料持久化 | 資料存在 Docker volume `amw-pgdata`。`docker compose down` **不會**刪資料；`down -v` **會刪除全部資料** |
| 資料庫初始化 | `db/initdb/*.sh` 只在 **volume 為空的首次啟動**執行一次（AgentMonitor migration 001–006、建立 `AMW_DB_USER` 角色、`web` schema、示範資料、授權） |
| `web` schema 升級 | 後端啟動時 `AMW_AUTO_MIGRATE=true`（預設）會自動套用尚未套用的 `backend/migrations/*.sql`（目前 001–010）。所以更新版本**通常不需手動跑 SQL**，但 migration **不可回滾** |
| AgentMonitor 資料表升級 | Web 不會修改 `public` schema；其 migration 由 AgentMonitor 管理者負責 |
| 修改 `.env` 的限制 | 既有資料庫建立後，改 `AMW_DB_PASSWORD`、`SEED_DEMO_DATA` **不會**生效（需 `ALTER ROLE` 或重新初始化）；`AMW_SECRET_KEY`、`WEB_PORT`、`AMW_COOKIE_SECURE` 改了重建容器即生效 |
| 目錄結構相依 | compose 以相對路徑唯讀掛載 `../agent-monitor/src/main/db/migrations`，本機與 Server 都必須保留該目錄結構 |

## 二、整體流程與本機／Server 差異

```text
本機改碼
  └─► ① 本機 Docker 全新部署驗證（第三章）
        └─► ② 用 Server 備份做升級演練（第四章）
              └─► ③ 取得新版本送到 Server（第八章）
                    └─► ④ Server 備份＋更新（第八章）
                          └─► ⑤ Server 驗證（第八章）
```

第一次上 Server（Server 上還沒有任何資料）時，①通過後直接走第六章「首次部署」即可，不需 ②。

| 項目 | 本機（Windows 測試） | Server（正式） |
|------|----------------------|----------------|
| `.env` 密碼／金鑰 | 簡單測試值即可（金鑰仍須 ≥ 32 字元） | 全新強隨機值，`chmod 600` |
| `SEED_DEMO_DATA` | `true` | `false` |
| `AMW_COOKIE_SECURE` | `false`（http） | 有 HTTPS 反向代理時 `true` |
| 資料 | 示範資料或 Server 備份還原 | 真實資料，更新前必備份 |
| 重置資料庫 | 可隨時 `down -v` | **禁止**，除非已確認備份可還原 |
| 換行格式 | 打包前確認 `db/initdb/*.sh` 為 LF | 同左（CRLF 會導致初始化失敗） |

---

# 本機（Windows）

## 三、本機 Docker 全新部署測試

前置：Windows 11 已安裝 Docker Desktop（WSL2 後端），啟動後 `docker version` 可同時看到 Client 與 Server。本機的 `5433` 常被 AgentMonitor 開發資料庫（`pnpm db:up`）占用；本 stack 預設用 `9090`、`5434`，通常不衝突。

### 步驟 1：建立 `.env`

```powershell
cd C:\Develop\AI\agent-monitor\apps\agent-monitor-web
copy .env.example .env      # 已有 .env 就不要覆蓋
notepad .env
```

| 變數 | 本機測試值 |
|------|-----------|
| `POSTGRES_PASSWORD`、`AMW_DB_PASSWORD` | 任意非 `change-me` 的測試值 |
| `AMW_SECRET_KEY` | ≥ 32 字元，可用 `python -c "import secrets;print(secrets.token_urlsafe(48))"` 產生 |
| `SEED_DEMO_DATA` | `true`（方便看畫面） |
| `AMW_COOKIE_SECURE` | `false` |

> 本機 `.env` 僅供測試，**不要複製到 Server**。

### 步驟 2：確認 `initdb` 換行為 LF

```powershell
Select-String -Path db\initdb\*.sh -Pattern "`r" -SimpleMatch | Measure-Object   # Count 必須為 0
```

### 步驟 3：建置並啟動

```powershell
docker compose up -d --build
docker compose ps
curl.exe http://localhost:9090/api/health
```

`docker compose ps` 三個服務應皆為 running／healthy；health 應回 `{"status":"ok",...,"webMigrationsPending":[]}`。

### 步驟 4：功能檢查

瀏覽器開 `http://localhost:9090`，以 `admin` 登入，檢查：登入、今日總覽、使用者／電腦對應管理、協作總覽 `/coach`、報告匯出。有問題先看 `docker compose logs backend`，修正後重複 `docker compose up -d --build`（不必清資料）。

### 步驟 5：（選用）重測全新初始化

```powershell
docker compose down -v          # 刪除本機 volume 內所有資料
docker compose up -d --build
```

用來確認 initdb 與全部 migration 在空資料庫可一次跑完。

## 四、本機升級演練（用 Server 備份驗證 migration）

全新部署測不到「舊資料庫 + 新版本」的升級路徑。把 Server 目前的資料庫備份帶回本機還原，再用新版程式啟動，即可事先演練 migration。**Server 尚無資料（首次部署）時可略過本章。**

```powershell
cd C:\Develop\AI\agent-monitor\apps\agent-monitor-web

# 1) 從 Server 取回備份（第九章產生的 dump）
scp <user>@<server>:/opt/backup/amw-YYYYMMDD.dump .

# 2) 本機重置為乾淨資料庫（會刪除本機 volume 內所有資料）
docker compose down -v
docker compose up -d db

# 3) 還原 Server 資料
docker compose cp .\amw-YYYYMMDD.dump db:/tmp/restore.dump
docker compose exec db psql -U postgres -d postgres -c "DROP DATABASE IF EXISTS agent_monitor WITH (FORCE)"
docker compose exec db psql -U postgres -d postgres -c "CREATE DATABASE agent_monitor"
docker compose exec db pg_restore -U postgres -d agent_monitor --no-owner /tmp/restore.dump

# 4) 以新版程式啟動，觀察 migration 是否成功
docker compose up -d --build
docker compose logs backend --tail=80
curl.exe http://localhost:9090/api/health      # webMigrationsPending 應為 []
```

通過標準：backend 無錯誤、`/api/health` 為 ok、以 Server 上既有帳號可登入並看到歷史資料。

> 還原的是真實資料，驗證完請 `docker compose down -v` 清掉並刪除 dump 檔。`AMW_DB_USER` 角色若在還原後缺少 `public` 唯讀權限，處理方式見第九章備註。

---

# Server

## 五、Server 前置條件

| 項目 | 需求 |
|------|------|
| 作業系統 | Linux（建議）或 Windows Server |
| Docker | Docker Engine＋Compose v2（`docker compose version` 可執行） |
| 網路 | 可連 Docker Hub（拉 `postgres`、`node`、`python`、`nginx` 基底映像）；**離線 Server 改用第七章** |
| 防火牆 | 只開放對外服務埠（預設 `9090`，或反向代理的 80/443）；`DB_PORT` 不可對外 |
| 磁碟 | 映像＋資料庫建議預留 ≥ 5 GB |

檢查：

```bash
docker --version
docker compose version
uname -m          # x86_64 才能使用本機 docker save 的映像（離線方式）
```

## 六、Server 首次部署（Server 可連網）

### 步驟 1：在本機打包部署檔

只需要兩個目錄：`agent-monitor/src/main/db/migrations` 與 `agent-monitor-web`（排除 `node_modules`、`.venv`、`dist`、真實 `.env`）。

**Windows PowerShell**（先 `cd` 到 repo 的 `apps` 目錄，指令為單行）：

```powershell
cd C:\Develop\AI\agent-monitor\apps
tar --exclude=node_modules --exclude=.venv --exclude=dist --exclude=__pycache__ --exclude=.pytest_cache --exclude=agent-monitor-web/amw-images.tar --exclude=agent-monitor-web/.env --exclude=agent-monitor-web/backend/.env --exclude=agent-monitor-web/backend/.env.local --exclude=agent-monitor-web/backend/.env.server -czf amw-deploy.tar.gz agent-monitor/src/main/db/migrations agent-monitor-web
```

> 只排除實際的 `.env`，**保留** `.env.example`（Server 上要由它複製出 `.env`）。`backend/.env*` 內含真實連線資訊，一律不要帶到 Server。打包前務必已完成第三章步驟 2 的 LF 檢查。

### 步驟 2：上傳並解開

```bash
scp amw-deploy.tar.gz <user>@<server>:/opt/
ssh <user>@<server>
mkdir -p /opt/agent-monitor-stack
tar -xzf /opt/amw-deploy.tar.gz -C /opt/agent-monitor-stack
```

解開後應為：

```text
/opt/agent-monitor-stack/
  agent-monitor/src/main/db/migrations/
  agent-monitor-web/            # docker-compose.yml、backend/、frontend/、db/、.env.example
```

> 也可以直接在 Server `git clone` 本 repo，效果相同。

### 步驟 3：建立 Server 專用 `.env`

**不要複製本機的 `.env`**，Server 必須使用全新的密碼與金鑰。

```bash
cd /opt/agent-monitor-stack/agent-monitor-web
cp .env.example .env
chmod 600 .env
# 產生隨機值（執行三次，分別用於三個欄位）
python3 -c "import secrets;print(secrets.token_urlsafe(48))"
vi .env
```

| 變數 | Server 設定 |
|------|-------------|
| `POSTGRES_PASSWORD` | 強隨機密碼（≥ 24 字元，避免 `#`、`$`、引號等特殊字元） |
| `AMW_DB_USER` | 維持 `amw_app` |
| `AMW_DB_PASSWORD` | 強隨機密碼（同上，與 `POSTGRES_PASSWORD` 不同） |
| `AMW_SECRET_KEY` | ≥ 32 字元隨機字串；更換會使所有登入失效，且 Coach 使用者代號會改變 |
| `WEB_PORT` | 對外埠，預設 `9090` |
| `DB_PORT` | 預設 `5434`，只綁 `127.0.0.1`，不要改成對外 |
| `AMW_COOKIE_SECURE` | 純 http 存取 → `false`；前面有 HTTPS 反向代理 → `true`（設錯會無法登入） |
| `SEED_DEMO_DATA` | 正式環境設 `false` |

### 步驟 4：建置並啟動

```bash
docker compose up -d --build
```

首次建置會下載基底映像並建置前後端，約數分鐘。

### 步驟 5：驗證

```bash
docker compose ps                          # db、backend、frontend 皆為 running／healthy
curl http://localhost:9090/api/health      # {"status":"ok",...,"webMigrationsPending":[]}
docker compose logs db | grep "\[init\]"   # 確認初始化各步驟皆已執行
docker compose logs backend | tail -30     # 無錯誤、web migration 已套用
```

瀏覽器開 `http://<server>:9090`，以 `admin` 登入。**登入後立即變更 admin 密碼。**

### 步驟 6：上線前安全檢查

- [ ] `admin` 密碼已變更
- [ ] `.env` 權限 `600`，且未被打包或提交到版控
- [ ] `SEED_DEMO_DATA=false`（若已載入示範資料，需自行清除或重新初始化）
- [ ] 前面加 HTTPS 反向代理，`AMW_COOKIE_SECURE=true`（改完 `.env` 執行 `docker compose up -d` 使其生效，見第十三章）
- [ ] 防火牆只開放對外服務埠，`DB_PORT` 未對外
- [ ] 已設定備份排程（見第九章）

## 七、離線部署（Server 無法連 Docker Hub）

前提：本機與 Server 同為 x86_64（amd64）；架構不同請改用 Server 上建置（第六章）。

```powershell
# 本機：建置並匯出映像
cd C:\Develop\AI\agent-monitor\apps\agent-monitor-web
docker compose build
docker save agent-monitor-web-backend agent-monitor-web-frontend postgres:17 -o amw-images.tar
scp amw-images.tar <user>@<server>:/opt/
```

```bash
# Server：載入映像後以 --no-build 啟動（其餘步驟同第六章步驟 1–3、5–6）
docker load -i /opt/amw-images.tar
cd /opt/agent-monitor-stack/agent-monitor-web
docker compose up -d --no-build
```

> 映像名稱由 compose 專案名（`name: agent-monitor-web`）決定。若 `docker compose build` 後 `docker images` 看到的名稱與上列不同，以實際名稱為準。`amw-images.tar` 約 250 MB，內容為映像，不含 `.env`，但請勿放入版控或公開位置。

## 八、Server 更新版本（已部署）

前提：新版已通過第三章（及有既有資料時的第四章）本機驗證。

### 更新前檢查

1. 本機版本已測試通過（後端 pytest、前端 vitest／build、本機 Docker 部署）。
2. 確認本次變更是否包含：
   - 新的 `backend/migrations/*.sql`（後端啟動時自動套用，**不可回滾**，更新前務必備份）
   - 新的 `.env` 變數（比對 `.env.example` 與 `docker-compose.yml` 的差異，手動補進 Server 的 `.env`）
   - `docker-compose.yml`、`db/initdb/` 變動（initdb 不會對既有資料庫重跑，需另外評估手動 SQL）
3. 預估停機時間：約 1–3 分鐘（重建 backend、frontend 容器；db 不重啟）。

### 步驟 1：Server 備份（必做）

```bash
cd /opt/agent-monitor-stack/agent-monitor-web
mkdir -p /opt/backup
# 資料庫邏輯備份
docker compose exec -T db pg_dump -U postgres -d agent_monitor -Fc > /opt/backup/amw-$(date +%Y%m%d-%H%M).dump
# 保留目前的 .env 與整個部署目錄
cp .env /opt/backup/env-$(date +%Y%m%d-%H%M)
cp -a /opt/agent-monitor-stack /opt/agent-monitor-stack.bak-$(date +%Y%m%d)
```

確認 dump 檔大小合理（非 0 bytes）。

### 步驟 2：把本機驗證過的版本送到 Server

兩種方式擇一：

**方式一：送程式碼，Server 上建置（Server 可連網，建議）**

本機依第六章步驟 1 打包（檔名建議加日期），上傳：

```bash
scp amw-deploy-20261103.tar.gz <user>@<server>:/opt/
```

**方式二：送本機驗證過的映像（Server 離線時必用；兩邊完全一致）**

```powershell
cd C:\Develop\AI\agent-monitor\apps\agent-monitor-web
# 以日期打版本標籤，方便 Server 回復舊版
docker tag agent-monitor-web-backend:latest agent-monitor-web-backend:20261103
docker tag agent-monitor-web-frontend:latest agent-monitor-web-frontend:20261103
docker save agent-monitor-web-backend:latest agent-monitor-web-frontend:latest agent-monitor-web-backend:20261103 agent-monitor-web-frontend:20261103 postgres:17 -o amw-images.tar
scp amw-images.tar <user>@<server>:/opt/
```

方式二**仍需**同時上傳部署檔（照方式一打包上傳），因為 compose 會掛載 `docker-compose.yml`、`db/`、`backend/migrations/` 等檔案。映像需同為 x86_64，Server 以 `uname -m` 確認。

### 步驟 3：覆蓋程式碼（保留 `.env`）

```bash
cd /opt/agent-monitor-stack
tar -xzf /opt/amw-deploy-20261103.tar.gz -C /opt/agent-monitor-stack
```

- 打包時已排除 `.env`，解開不會覆蓋 Server 的 `.env`；請確認 `agent-monitor-web/.env` 仍在。
- 此方式只會覆蓋、不會刪除舊檔；若新版**刪除或改名**了檔案（如舊 migration），請手動移除舊檔，或改為「清空程式目錄後重解」（務必先備份 `.env`）。
- 若有新 `.env` 變數，編輯 `.env` 補上。

### 步驟 4：重新建置並套用

```bash
cd /opt/agent-monitor-stack/agent-monitor-web

# 方式一（Server 上建置）
docker compose up -d --build

# 方式二（本機映像）
docker load -i /opt/amw-images.tar
docker compose up -d --no-build
```

compose 只會重建有變動的服務；`db` 映像不變則不會重啟，**資料卷保留，不重新初始化**。只改了前端或後端時，也可單獨更新：`docker compose up -d --build backend`（或 `frontend`）。

### 步驟 5：驗證

```bash
docker compose ps
curl http://localhost:9090/api/health          # status 為 ok，webMigrationsPending 為 []
docker compose logs --tail=50 backend          # 確認新 migration 套用成功、無錯誤
```

人工檢查（同第三章步驟 4）：登入、協作總覽 `/coach`、管理頁面可正常開啟；瀏覽器強制重新整理（Ctrl+F5）確認載入新版前端（index.html 為 no-store，雜湊檔名資源會自動換新）。

### 步驟 6：清理

```bash
docker image prune -f      # 移除無標籤的舊映像層，不影響執行中的容器與資料卷
```

更新前的備份與 `agent-monitor-stack.bak-*` 請至少保留一個維運週期再清理。

---

# 維運

## 九、備份與還原

### 排程備份（建議每日）

```bash
# crontab -e
0 2 * * * cd /opt/agent-monitor-stack/agent-monitor-web && docker compose exec -T db pg_dump -U postgres -d agent_monitor -Fc > /opt/backup/amw-$(date +\%Y\%m\%d).dump && find /opt/backup -name 'amw-*.dump' -mtime +14 -delete
```

備份檔含使用者與互動資料，請限制存取權限並考慮異地保存。

### 還原資料庫

```bash
cd /opt/agent-monitor-stack/agent-monitor-web
docker compose stop backend frontend
docker compose exec -T db psql -U postgres -d postgres -c "DROP DATABASE agent_monitor WITH (FORCE)"
docker compose exec -T db psql -U postgres -d postgres -c "CREATE DATABASE agent_monitor"
docker compose exec -T db pg_restore -U postgres -d agent_monitor --no-owner < /opt/backup/amw-YYYYMMDD.dump
docker compose up -d
```

> 還原後務必確認 `AMW_DB_USER` 角色對 `public` 仍具唯讀權限（可 `docker compose logs backend` 與 `/api/health` 檢查）；若角色權限遺失，可手動執行 `db/initdb/90-grants.sh` 內的授權 SQL。

## 十、回復（更新失敗時）

| 狀況 | 做法 |
|------|------|
| 新版程式有問題，**未套用新 migration**（或 migration 向下相容） | 還原舊程式碼（`/opt/agent-monitor-stack.bak-YYYYMMDD`），再 `docker compose up -d --build`；若用方式二，改用舊日期標籤的映像 |
| 新版已套用 migration，且舊版程式不相容 | 先依第九章還原更新前的資料庫備份，再還原舊程式碼並重建 |
| 容器起不來 | `docker compose logs <service>` 查原因；backend 啟動失敗常見原因：`.env` 仍為 `change-me`、`AMW_SECRET_KEY` 太短、資料庫密碼不符 |

回復指令範例：

```bash
cd /opt
mv agent-monitor-stack agent-monitor-stack.failed
cp -a agent-monitor-stack.bak-YYYYMMDD agent-monitor-stack
cd agent-monitor-stack/agent-monitor-web
docker compose up -d --build
```

## 十一、日常維運指令

本機與 Server 通用（在 `agent-monitor-web` 目錄執行）。

| 目的 | 指令 |
|------|------|
| 查看狀態 | `docker compose ps` |
| 即時日誌 | `docker compose logs -f backend`（或 `db`、`frontend`） |
| 重啟單一服務 | `docker compose restart backend` |
| 停止（保留資料） | `docker compose down` |
| 啟動 | `docker compose up -d` |
| 連入資料庫 | `docker compose exec db psql -U postgres -d agent_monitor` |
| 使修改後的 `.env` 生效 | `docker compose up -d`（會重建設定變動的容器） |
| 磁碟用量 | `docker system df` |
| **重新初始化（刪除所有資料）** | `docker compose down -v` 後 `docker compose up -d --build`（Server 禁止隨意使用） |

## 十二、常見問題

| 現象 | 原因／處理 |
|------|-----------|
| `docker compose up` 立即報「請在 .env 設定 …」 | `.env` 缺少必填變數（`POSTGRES_PASSWORD`、`AMW_DB_PASSWORD`、`AMW_SECRET_KEY`） |
| backend 容器反覆重啟 | 看 `docker compose logs backend`；多為仍用 `change-me` 佔位值、金鑰 < 32 字元，或 `.env` 的 `AMW_DB_PASSWORD` 與既有資料庫不一致 |
| `Container …backend-1 Error dependency backend failed to start`（backend unhealthy） | 先看 `docker compose logs backend`。若末行是 `psycopg.errors.InsufficientPrivilege: permission denied for table coach_…`：`web` schema 的資料表擁有者不是 `AMW_DB_USER`（例如曾用 `postgres` 帳號連線讓 backend 自動套用 migration 002–010）。修復：用 `postgres` 連入 `agent_monitor`，把 `web` schema 內的資料表（及非 owned 的序列、函式）`ALTER … OWNER TO amw_app`，再 `docker compose up -d`。若資料不需保留，`docker compose down -v` 重新初始化最單純。若 backend 日誌正常、只是 `up` 當下尚未 healthy（healthcheck 有 20 秒寬限），稍後再執行一次 `docker compose up -d` 即可 |
| 登入後馬上被登出／無法登入 | 以 http 存取卻設了 `AMW_COOKIE_SECURE=true`；或反向代理未傳 `X-Forwarded-Proto` |
| db 初始化時出現 `\r: command not found` 類錯誤 | `db/initdb/*.sh` 為 CRLF；改成 LF 後 `docker compose down -v` 重新初始化（空庫才可） |
| `/api/health` 回報 AgentMonitor migration 不足 | AgentMonitor 資料庫需升級到 migration 006 以上，由 AgentMonitor 管理者處理 |
| 改了 `AMW_DB_PASSWORD` 後 backend 連不上 | 既有資料庫不會同步新密碼：`docker compose exec db psql -U postgres -c "ALTER ROLE amw_app PASSWORD '<新密碼>'"` |
| 載入映像後 `exec format error` | 本機與 Server CPU 架構不同，改在 Server 上 `--build` |
| 埠被占用 | 修改 `.env` 的 `WEB_PORT` 或 `DB_PORT` 後 `docker compose up -d` |
| 本機 Docker Desktop 無法啟動／`docker version` 看不到 Server | 確認 Docker Desktop 與 WSL2 已啟動 |

## 十三、HTTPS 反向代理範例（選用）

前面加一層 nginx／Caddy 終結 HTTPS，後方轉給 `http://127.0.0.1:9090`，並將 `.env` 設 `AMW_COOKIE_SECURE=true`。

```nginx
server {
    listen 443 ssl;
    server_name monitor.example.com;
    ssl_certificate     /etc/ssl/monitor.crt;
    ssl_certificate_key /etc/ssl/monitor.key;

    location / {
        proxy_pass http://127.0.0.1:9090;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }
}
```

若僅由反向代理對外，可把 `docker-compose.yml` 中 frontend 的 `ports` 改為 `"127.0.0.1:${WEB_PORT:-9090}:80"`，避免繞過 HTTPS 直連。

---

# 桌面程式 AgentMonitor（建置與安裝）

AgentMonitor 是 Electron 桌面程式（`apps/agent-monitor`），在使用者電腦常駐系統匣，定時讀取本機 AI Agent 對話紀錄並寫入 PostgreSQL。它的資料庫就是 Web 讀取的 `agent_monitor` 資料庫（共用庫情境見 [README_DB.md](README_DB.md)）。以下指令在 `apps\agent-monitor` 目錄、PowerShell 執行。

## 十四、建置前置條件與環境

| 項目 | 用途 | 備註 |
|------|------|------|
| Windows 10／11 | 建置與執行（只支援 Windows x64） | 開發與驗證在 Windows 11 |
| Node.js | 建置、封裝 | 開發與驗證使用 v24.14.0；其他版本未測試 |
| pnpm | 套件管理 | 開發環境為 11.5.2；`pnpm-workspace.yaml` 以 `allowBuilds` 明確允許 `electron`、`esbuild` 執行安裝腳本 |
| Docker Desktop | 開發用 PostgreSQL（`pnpm db:up`）、打包版驗證 | 須先自行安裝並啟動；沒有資料庫仍可封裝，但「打包版驗證」會被標為略過（驗證缺口） |
| 網路 | 首次安裝套件、下載 Electron 與打包元件 | 之後可離線重建 |
| Python 3 + Pillow + numpy | 只在要重新產生圖示時需要 | 一般建置不需要 |

> 若在 VS Code 內建終端機執行 Electron 無法開窗，是因為該終端機設了 `ELECTRON_RUN_AS_NODE=1`；`pnpm dev`、`pnpm preview` 與 `pnpm release` 已自動移除此變數。

### 取得原始碼並驗證環境

```powershell
cd C:\Develop\AI\agent-monitor\apps\agent-monitor
pnpm install        # postinstall 會下載 Electron 執行檔
pnpm db:up          # 開發用 PostgreSQL 17，127.0.0.1:5433；確認 docker ps 看得到 agent-monitor-db
pnpm typecheck
pnpm test           # 整合測試需要上一步的資料庫
pnpm dev            # 啟動開發版，確認畫面正常
```

開發用資料庫的預設帳密（`cm_admin`／`cm_app`）只適合本機開發，說明見 [apps/agent-monitor/README.md](../../apps/agent-monitor/README.md) 的「開發用資料庫帳號」。

## 十五、建置安裝檔與發佈新版

### 一個指令封裝

```powershell
pnpm db:up          # 打包版驗證需要資料庫（沒開也能封裝，但驗證會被標為缺口）
pnpm release        # 產出 release\AgentMonitor_Setup_<版本>.exe
```

`pnpm release` 依序通過下列關卡，任何一關失敗即停止並說明是哪一關：

| 關卡 | 內容 |
|------|------|
| 前置檢查 | 偵測 `AgentMonitor.exe` 是否執行中（執行中會失敗，請先關閉）；清除舊的 `release/` |
| 型別檢查與測試 | `pnpm typecheck`、`pnpm test` |
| 建置 | `pnpm build`（`electron-vite build`，輸出到 `out/`） |
| 打包 | `electron-builder --win --publish never`（只產生本機安裝檔，不發佈） |
| 安裝檔內容檢查 | `app.asar` 不得含 `config.json`、`.env*`、測試檔、`.map`，且須含圖示與主程式 |
| 打包版驗證 | 跑 `scripts/e2e-packaged.mjs`（直接啟動 `release/win-unpacked`，不執行安裝程式）；連不上資料庫（127.0.0.1:5433）時標為「略過」 |
| 建置紀錄 | 寫入 `release/build-info.json` |

參數：`--skip-tests`（略過型別檢查與測試）、`--skip-e2e`（略過打包版驗證）、`--strict`（有任何關卡被略過就以失敗結束）。**被略過的關卡不算通過**：`build-info.json` 的 `verified` 會是 `false`，結尾也會列出驗證缺口。內部試用可用 `pnpm release --skip-tests --skip-e2e`（約 1 分鐘內完成），請勿當正式版交付。

### 發佈新版的完整步驟

1. **改版本**：只改 `package.json` 的 `version`（語意化版本：修正與文字 → PATCH；向下相容的新功能 → MINOR；資料庫或設定檔不相容 → MAJOR）。安裝檔檔名、檔案屬性、畫面（使用者 →「基本資料」）與 `e2e-packaged` 的期望值都由它帶出。
2. **依影響範圍跑端到端腳本**（需先 `pnpm build` 與 `pnpm db:up`）：

   | 改了什麼 | 建議腳本（`node scripts/<名稱>`） |
   |----------|--------------------------------|
   | 畫面、圖表、SKILL／工具顯示 | `e2e-screens.mjs`、`e2e-history.mjs` |
   | 設定畫面、管理者密碼 | `e2e-settings.mjs` |
   | 掃描、各 Agent 解析與匯入、Agent 切換器、共用資料庫 | `e2e-scan.mjs`、`e2e-multisource.mjs` |
   | 資料庫連線與重連 | `e2e-db-down.mjs`（會暫時停止 `agent-monitor-db` 容器） |
   | 視窗、系統匣、單一執行個體 | `e2e-lifecycle.mjs` |
   | 動到解析或查詢的效能 | `e2e-real-data.mjs`（讀真實對話快照，只輸出統計） |

3. **新增了 migration 時**：實際啟動程式讓它套用，並檢查 `schema_migrations` 與表結構；**共用資料庫需由管理者先升級**，否則尚未升級的 AgentMonitor 用戶端會因資料庫版本較新而降為唯讀（做法見 [README_DB.md](README_DB.md)）。
4. **更新文件**：README 的「開發階段歷程」「已知限制」；需要同步現況紀錄與對外說明時，依序執行 `/repo-update update agent-monitor`、`/repo-update release agent-monitor`。
5. **關閉執行中的 AgentMonitor**（含系統匣的已安裝版與先前打包的 `win-unpacked`；開發版 `pnpm dev` 可不關），否則前置檢查會失敗。
6. **啟動資料庫**：`pnpm db:up`。
7. **封裝**：`pnpm release`。成功時最後會印出安裝檔位置；若有被略過的關卡會列出「驗證缺口」。
8. **檢查產物**（都在 `release\`）：

   | 檔案 | 說明 |
   |------|------|
   | `AgentMonitor_Setup_<版本>.exe` | 安裝檔（約 107 MB，**未簽章**） |
   | `AgentMonitor_Setup_<版本>.exe.blockmap` | 差異更新用的區塊對照（目前未使用自動更新） |
   | `build-info.json` | 建置紀錄；`verified` 必須為 `true` 才代表所有關卡都實際通過 |
   | `win-unpacked\` | 未安裝版（可直接執行 `AgentMonitor.exe`，供驗證用） |
   | `builder-debug.yml`、`builder-effective-config.yaml` | electron-builder 的除錯資訊與實際生效設定 |

9. **核對雜湊**：`Get-FileHash release\AgentMonitor_Setup_<版本>.exe -Algorithm SHA256` 的結果應與 `build-info.json` 的 `installer.sha256` 相同。
10. **（建議）在乾淨的 Windows 環境實測**安裝、啟動、解除安裝（見第十六章）；目前**尚未實測**過。
11. **交付**：安裝檔連同其 SHA-256 一併提供，並說明：未簽章會出現 SmartScreen 警告、需先備妥資料庫。

> 檢查 `build-info.json` 的 `version` 是否等於 `package.json` 目前的 `version`：`release\` 是建置產物，每次封裝都會重建，**不要手動修改**，也不要把舊版產物當成新版交付。

### 手動分步封裝（除錯時使用）

`pnpm release` 等同依序執行下列指令；某一關失敗時可單獨重跑：

```powershell
pnpm typecheck
pnpm test
pnpm build                                          # 產生 out\
pnpm exec electron-builder --win --publish never    # 產生 release\
node scripts/e2e-packaged.mjs                       # 打包版端對端驗證（需 pnpm db:up）
```

- 第一次打包需要網路；實測 `pnpm build` 後約 40 秒內完成打包，整個 `pnpm release`（含測試與驗證）約 2 分鐘。
- `pnpm dist` 只建置並打包（不含檢查與驗證），輸出到 `release\`。
- 只想確認畫面、不出安裝檔：`pnpm build` 後 `pnpm preview`。
- 直接執行 `release\win-unpacked\AgentMonitor.exe` 目視確認時，它會讀取真實的設定檔與資料庫，並與開發版、已安裝版搶同一個單一實例鎖，請先關閉其他實例。

### 安裝檔的相關設定（`package.json` 的 `build`）

| 設定 | 值 |
|------|----|
| 安裝程式 | NSIS，x64；`oneClick: false`、`allowToChangeInstallationDirectory: true`（可選安裝位置） |
| 安裝範圍 | `perMachine: false`：只安裝給目前使用者 |
| 解除安裝 | `deleteAppDataOnUninstall: false`：不刪除使用者資料 |
| 檔名 | `AgentMonitor_Setup_${version}.exe` |
| 打包內容白名單 | `out/**/*`、`resources/**/*`、`package.json`，排除 `*.map`；`asar: true` |
| 圖示 | 原稿 `build/icon.svg`；`python scripts/make-icon.py`（需 Pillow、numpy）重新產生 `build/icon.ico`、`resources/icon.png`、`resources/tray.png` |

## 十六、在使用者電腦安裝與升級

> 以下為預期流程，**尚未在乾淨的 Windows 環境實測**；`pnpm release` 的打包版驗證只啟動 `win-unpacked`，不執行安裝程式。

### 步驟 1：備妥資料庫（安裝檔不含資料庫）

- **使用團隊共用的 PostgreSQL**：向管理者取得連線資訊，於步驟 2 填入設定檔。共用庫由管理者先建立／升級（見 [README_DB.md](README_DB.md)）。
- **使用本機資料庫**：安裝並啟動 Docker Desktop 後執行（等同開發用 `docker-compose.yml`；請把 `<管理者密碼>` 換成自己的密碼，不要沿用範例預設值）：

  ```powershell
  docker run -d --name agent-monitor-db --restart unless-stopped `
    -e POSTGRES_DB=agent_monitor -e POSTGRES_USER=cm_admin -e POSTGRES_PASSWORD=<管理者密碼> `
    -p 127.0.0.1:5433:5432 -v agent-monitor-data:/var/lib/postgresql/data postgres:17
  ```

### 步驟 2：建立設定檔（建議）

位置 `%APPDATA%\AgentMonitor\config.json`（可用環境變數 `AGENT_MONITOR_CONFIG` 覆寫），內容依 `config.example.json`：

```json
{
  "database": {
    "host": "127.0.0.1",
    "port": 5433,
    "database": "agent_monitor",
    "user": "cm_app",
    "password": "<自己的應用密碼>",
    "adminUser": "cm_admin",
    "adminPassword": "<管理者密碼>"
  },
  "scan": {
    "intervalMinutes": 10,
    "projectsDir": "",
    "codexDir": "",
    "geminiDir": "",
    "copilotDir": ""
  }
}
```

- `password`、`adminPassword` 換成自己的值；`adminPassword` 要與步驟 1 的 `POSTGRES_PASSWORD` 相同。
- 連共用資料庫時，一般使用者的設定不需要 `adminUser`／`adminPassword`；管理者第一次升級共用庫才需加上 `"migrate": "auto"` 與管理帳密。
- `scan` 的目錄留空字串＝使用預設位置（Claude `~/.claude/projects`、Codex `~/.codex/sessions`、Gemini `~/.gemini/tmp`、Copilot `%APPDATA%/Code/User/workspaceStorage`）。
- 沒有設定檔時程式使用開發預設帳密，只適合本機試用。**設定檔含明文密碼，請限制檔案權限。** 資料庫連線也可以安裝後在應用程式內修改（左下角「使用者」→「設定」→「資料庫連線」）。

### 步驟 3：執行安裝檔

執行 `AgentMonitor_Setup_<版本>.exe`。Windows SmartScreen 可能顯示「未知的發行者」（安裝檔未簽章），選「其他資訊」→「仍要執行」；企業環境也可能被政策擋下。可選安裝位置，預設只安裝給目前使用者。

### 步驟 4：首次啟動與驗證

1. 首次啟動自動建立資料庫與資料表（本機庫；共用庫預設只檢查版本，不自動升級），各 Agent 只建立掃描基準線、**不匯入歷史**；程式縮在系統匣常駐。
2. 左下角「使用者」→「基本資料」確認版本、電腦名稱與帳號。
3. （選用）匯入歷史資料：「使用者」→「設定」（需管理者密碼；**預設密碼見 [apps/agent-monitor/README.md](../../apps/agent-monitor/README.md) 的「設定的入口與管理者密碼」，請盡快變更**）→ 手動匯入。
4. 開機自動啟動只在**打包版**生效：安裝後第一次啟動時註冊，之後登入 Windows 會以 `--hidden` 啟動並縮在系統匣；要停用請至「工作管理員 → 啟動應用程式」。尚未在乾淨環境實測重開機行為。

### 升級

直接執行新版安裝檔即可；**覆蓋安裝是否保留設定與資料尚未實測**，升級前建議先備份 `%APPDATA%\AgentMonitor` 與資料庫。共用資料庫的新版 migration 須由管理者先升級，否則舊用戶端會因資料庫版本較新而降為唯讀；反之，資料庫較舊時新版用戶端會拒絕連線並提示管理者升級。

### 解除安裝

由 Windows「已安裝的應用程式」移除。**不會刪除**使用者資料（`%APPDATA%\AgentMonitor` 的設定檔與資料庫內容），需要的話請自行刪除。解除安裝時**尚未**清除開機自動啟動的登錄項目，會殘留一筆指向已不存在檔案的項目（無害，需手動清理）。

## 十七、桌面程式的兩個執行環境

| 項目 | 開發版（`pnpm dev`） | 已安裝版 |
|------|----------------------|----------|
| 資料庫 | `pnpm db:up` 的 `127.0.0.1:5433`，預設帳密 | 依 `%APPDATA%\AgentMonitor\config.json` |
| 單一實例鎖 | 與已安裝版、`win-unpacked` 互斥 | 同左 |
| 封裝時 | 執行中不影響封裝 | **執行中無法重新封裝**，須先關閉 |
| 設定資料夾 | `%APPDATA%\AgentMonitor` | 同左 |

## 十八、桌面程式封裝疑難排解

| 現象 | 原因與處理 |
|------|------------|
| 前置檢查失敗：偵測到 `AgentMonitor.exe` 正在執行 | 關閉系統匣的 AgentMonitor（或在工作管理員結束 `AgentMonitor.exe`）後重跑；開發版不受影響 |
| 打包版驗證被標為「略過」 | 連不上 `127.0.0.1:5433`，先 `pnpm db:up`；略過的關卡不算通過 |
| `e2e-packaged` 逾時：取得畫面偵錯連線 | 通常是已有同一個 userData 的實例佔用單一實例鎖；腳本已改用獨立暫存 userData，若仍發生請檢查是否有殘留的 `AgentMonitor.exe` |
| 找不到預期的安裝檔 | 檔名由 `package.json` 的 `build.nsis.artifactName` 與 `version` 決定，檢查這兩處 |
| 安裝檔內容檢查失敗 | `app.asar` 含了不該有的檔案（設定檔、`.env`、測試檔、`.map`）；檢查 `package.json` 的 `build.files` 白名單 |
| 圖示沒有更新 | 重跑 `python scripts/make-icon.py` 與 `pnpm release`；Windows 的圖示快取可能暫時顯示舊圖 |
| electron-builder 出現 Implicit publishing 警告 | `pnpm release` 已以 `--publish never` 關閉；手動執行 electron-builder 時請自行加上 |
| 下載 Electron 或元件失敗 | 檢查網路與代理設定後重跑 |
| VS Code 終端機執行 Electron 無法開窗 | 該終端機設了 `ELECTRON_RUN_AS_NODE=1`；改用 `pnpm dev`／`pnpm preview`，或先移除該變數 |

---

## 十九、尚未確認事項

- 桌面程式（第十四～十八章）依 `apps/agent-monitor` 的 `package.json`、`scripts/release.mjs`、`config.example.json` 與其 README 整理，**尚未在乾淨的 Windows 環境實測安裝、覆蓋升級與解除安裝**；安裝檔未簽章、圖示尚未經過品牌確認、不含自動更新。
- 本文的指令依 `docker-compose.yml`、`.env.example`、`Dockerfile`、`db/initdb/` 內容與既有 README 整理，**尚未在實際本機或 Server 上逐步演練**；首次執行請先在測試環境驗證。
- 還原流程中「角色權限重建」依 `90-grants.sh` 的行為推論，實際還原後請以 `/api/health` 與登入驗證。
- 若 Server 要改連既有的共用 PostgreSQL（如 `backend/.env.server` 所示的外部資料庫），而非 compose 內的 `db` 容器，需調整 compose（移除 `db`、讓 backend 指向外部主機），本文未涵蓋。
