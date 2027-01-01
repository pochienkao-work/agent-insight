#!/bin/bash
# 資料庫首次初始化（僅在資料目錄為空時由 postgres 映像自動執行一次）：
#   1. 套用 AgentMonitor 的 migration（public schema，來源 apps/agent-monitor/src/main/db/migrations）
#   2. 建立 Web 專用低權限角色，並套用 Web 的 migration（web schema，來源 backend/migrations）
# 之後 AgentMonitor 若升級 migration，仍由 AgentMonitor 管理者負責；Web 不會修改 public。
set -euo pipefail

: "${AMW_DB_USER:?AMW_DB_USER 未設定}"
: "${AMW_DB_PASSWORD:?AMW_DB_PASSWORD 未設定}"
PSQL=(psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB")

echo "[init] 套用 AgentMonitor migration（public）"
"${PSQL[@]}" -c "CREATE TABLE IF NOT EXISTS public.schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
for f in $(ls /migrations/agent-monitor/*.sql | sort); do
  v="$(basename "$f" .sql)"
  echo "[init]   $v"
  # 004 會以 current_setting 補既有資料的身分；全新資料庫沒有既有資料，給固定佔位值即可
  {
    echo "BEGIN;"
    echo "SELECT set_config('agentmonitor.os_user','init',true), set_config('agentmonitor.hostname','INIT',true);"
    cat "$f"
    echo ";"
    echo "INSERT INTO public.schema_migrations (version) VALUES ('$v') ON CONFLICT DO NOTHING;"
    echo "COMMIT;"
  } | "${PSQL[@]}" -q
done

echo "[init] 建立 Web 角色 $AMW_DB_USER 與 web schema"
"${PSQL[@]}" -q \
  -v app_user="$AMW_DB_USER" -v app_password="$AMW_DB_PASSWORD" -v dbname="$POSTGRES_DB" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',
              :'app_user', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SELECT format('ALTER ROLE %I PASSWORD %L', :'app_user', :'app_password') \gexec
-- CONNECT＋CREATE：後端啟動時的 CREATE SCHEMA IF NOT EXISTS 需要 CREATE（只能建新 schema；PG15+ 的 public 預設不開放 CREATE）
SELECT format('GRANT CONNECT, CREATE ON DATABASE %I TO %I', :'dbname', :'app_user') \gexec
-- web schema 歸 Web 角色所有；public 的 AgentMonitor 資料表只給 SELECT（權限層唯讀）
SELECT format('CREATE SCHEMA IF NOT EXISTS web AUTHORIZATION %I', :'app_user') \gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user') \gexec
SQL

echo "[init] 套用 Web migration（web）"
for f in $(ls /migrations/web/[0-9][0-9][0-9]_*.sql | sort); do
  v="$(basename "$f" .sql)"
  echo "[init]   $v"
  {
    echo "BEGIN;"
    echo "SET LOCAL ROLE \"$AMW_DB_USER\";"
    echo "SET LOCAL search_path TO web;"
    echo "CREATE TABLE IF NOT EXISTS web.schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());"
    cat "$f"
    echo ";"
    echo "INSERT INTO web.schema_migrations (version) VALUES ('$v') ON CONFLICT DO NOTHING;"
    echo "COMMIT;"
  } | "${PSQL[@]}" -q
done
