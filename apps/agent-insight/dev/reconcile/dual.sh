#!/usr/bin/env bash
# 雙端去重：同一份本機紀錄快照，AgentMonitor 直接寫庫、AgentInsight 經 Ingest Service 上報到同一資料庫，兩種先後順序都驗證。
# 用法：bash dev/reconcile/dual.sh <尚不存在的暫存目錄> [claude|all]（PATH 上的 python 須已安裝 ingest/requirements.txt）
# 快照含本機對話紀錄：只放在暫存目錄，結束時刪除；AgentMonitor 端使用一次性 Docker PostgreSQL。
set -euo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
APP=$(cd "$(dirname "$0")/../.." && pwd)
W=$(cygpath -m "${1:?請指定暫存目錄}"); SCOPE=${2:-claude}; PORT=55439
[ -e "$W" ] && { echo "目錄已存在，請指定新的目錄：$W"; exit 2; }
mkdir -p "$W/home" "$W/am" "$W/out"
# 只刪除本腳本建立的快照與含內容的輸出
cleanup() { [ -n "${SRV:-}" ] && taskkill //F //T //PID "$(cat /proc/$SRV/winpid)" >/dev/null 2>&1; docker rm -f agent-insight-recon >/dev/null 2>&1 || true; rm -rf "${W:?}/home"; rm -f "${W:?}/out/am.json" "${W:?}/out/ai.json" "${W:?}/out/ai.db" "${W:?}/out/ai.db-wal" "${W:?}/out/ai.db-shm"; }
trap cleanup EXIT
trap 'exit 1' INT TERM

copy() { if [ -e "$HOME/$1" ]; then mkdir -p "$W/home/$(dirname "$1")"; cp -rp "$HOME/$1" "$W/home/$(dirname "$1")/" || echo "警告：$1 有檔案無法複製（使用中的鎖定檔），兩端以同一份快照比對"; fi; }
copy .claude/projects
if [ "$SCOPE" = all ]; then
  copy .codex/sessions; copy .codex/session_index.jsonl
  for d in tmp antigravity antigravity-ide antigravity-cli; do copy ".gemini/$d"; done
  copy AppData/Roaming/Code/User/workspaceStorage
fi

cp -r "$APP/../agent-monitor/src/." "$W/am/am"
cp "$APP/dev/reconcile/am-entry.ts" "$W/am/entry.ts"
echo '{"type":"module"}' > "$W/am/package.json"
(cd "$W/am" && npm install --silent --no-save pg@8 >/dev/null 2>&1)
(cd "$APP" && node_modules/.bin/vite build --ssr "$W/am/entry.ts" --outDir "$W/am/dist" --logLevel error --configLoader runner)

docker run -d --name agent-insight-recon -e POSTGRES_PASSWORD=recon-admin-pw -p 127.0.0.1:$PORT:5432 postgres:17 >/dev/null
for _ in $(seq 60); do docker exec agent-insight-recon pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done

(cd "$APP/src-tauri" && cargo build -q --release --example reconcile) || exit 1
ING="$APP/../agent-monitor-web/ingest"
export AMW_INGEST_DB_PASSWORD=$(python -c "import secrets;print(secrets.token_hex(16))")
export RECON_INGEST_URL=http://127.0.0.1:8113
export RECON_INGEST_TOKEN=$(python "$ING/issue_token.py" --tokens "$W/out/tokens.json" --hostname "$(python -c 'import socket;print(socket.gethostname())')" --os-user "$(python -c 'import getpass;print(getpass.getuser())')" | tail -1 | tr -d '\r')
ENTRY=$(ls "$W/am/dist"/entry.* | head -1)
# 只讓兩端程式看到快照
am_scan() { (cd "$W/am" && USERPROFILE="$W/home" APPDATA="$W/home/AppData/Roaming" RECON_PG_PORT=$PORT RECON_OUT="$W/out/am.json" node "$ENTRY") || exit 1; }
ai_upload() { rm -f "${W:?}/out/ai.db" "${W:?}/out/ai.db-wal" "${W:?}/out/ai.db-shm"; USERPROFILE="$W/home" APPDATA="$W/home/AppData/Roaming" "$APP/src-tauri/target/release/examples/reconcile.exe" "$W/out/ai.db" "$W/out/am.json" "$W/out/ai.json" || exit 1; }
sql() { docker exec -i agent-insight-recon psql -tA -q -v ON_ERROR_STOP=1 -U postgres -d recon -c "$1" | tr -d '\r'; }
counts() { sql "SELECT concat_ws(' ', 'project='||(SELECT count(*) FROM project), 'session='||(SELECT count(*) FROM session), 'message='||(SELECT count(*) FROM message), 'part='||(SELECT count(*) FROM message_part), 'usage='||(SELECT count(*) FROM usage), 'tool_call='||(SELECT count(*) FROM tool_call), 'tokens='||(SELECT sum(input_tokens+output_tokens+cache_creation_tokens+cache_read_tokens) FROM usage), 'sidechain='||(SELECT count(*) FROM message WHERE sidechain), 'subagent='||(SELECT count(*) FROM session WHERE is_subagent))"; }

am_scan; echo "1. AgentMonitor 先寫入：$(counts)"
docker exec -i -e AMW_INGEST_DB_PASSWORD="$AMW_INGEST_DB_PASSWORD" agent-insight-recon psql -q -v ON_ERROR_STOP=1 -U postgres -d recon < "$ING/sql/create_ingest_role.sql" >/dev/null || exit 1
(cd "$ING" && AMW_INGEST_DB_PORT=$PORT AMW_INGEST_DB_NAME=recon INGEST_TOKENS_FILE="$W/out/tokens.json" exec python -m uvicorn app.main:app_factory --factory --host 127.0.0.1 --port 8113 --log-level warning >"$W/out/ingest.log" 2>&1) & SRV=$!
sleep 3
ai_upload; echo "   AgentInsight 再上報：$(counts)"
sql "TRUNCATE project, session, message, message_part, usage, tool_call, scan_state CASCADE"
ai_upload; echo "2. AgentInsight 先上報：$(counts)"
am_scan; echo "   AgentMonitor 再寫入：$(counts)"
echo "Ingest 日誌中的警告／錯誤行數：$(grep -c -E 'WARNING|ERROR' "$W/out/ingest.log")"
