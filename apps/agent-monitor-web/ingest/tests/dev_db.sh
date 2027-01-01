#!/usr/bin/env bash
# 建立一次性的開發用 PostgreSQL：套用 AgentMonitor migration、建立空的 web schema、套用 create_ingest_role.sql。
# 用法：source tests/dev_db.sh <容器名稱> <埠號>（密碼為本次隨機產生，只存在環境變數）
NAME=${1:?容器名稱}; PORT=${2:?埠號}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export INGEST_TEST_ADMIN_PASSWORD=$(python -c "import secrets;print(secrets.token_hex(16))")
export AMW_INGEST_DB_PASSWORD=$(python -c "import secrets;print(secrets.token_hex(16))")
export INGEST_TEST_PORT=$PORT
MSYS_NO_PATHCONV=1 docker run -d --name "$NAME" -e POSTGRES_PASSWORD="$INGEST_TEST_ADMIN_PASSWORD" -e POSTGRES_DB=agent_monitor -p "127.0.0.1:$PORT:5432" postgres:17 >/dev/null || return 1
for _ in $(seq 60); do docker exec "$NAME" pg_isready -q -h 127.0.0.1 -U postgres -d agent_monitor && break; sleep 1; done
psql_in() { docker exec -i -e AMW_INGEST_DB_PASSWORD="$AMW_INGEST_DB_PASSWORD" "$NAME" psql -q -v ON_ERROR_STOP=1 -U postgres -d agent_monitor "$@"; }
for f in "$HERE"/../../../agent-monitor/src/main/db/migrations/*.sql; do
  { echo "BEGIN;"; echo "SELECT set_config('agentmonitor.os_user','init',true), set_config('agentmonitor.hostname','INIT',true);"; cat "$f"; echo ";COMMIT;"; } | psql_in >/dev/null || return 1
done
echo "CREATE SCHEMA web; CREATE TABLE web.secret (v text);" | psql_in || return 1
psql_in < "$HERE/../sql/create_ingest_role.sql" >/dev/null || return 1
psql_in < "$HERE/../sql/create_ingest_role.sql" >/dev/null || return 1   # 可重複執行
