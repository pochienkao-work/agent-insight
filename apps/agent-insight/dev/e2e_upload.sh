#!/usr/bin/env bash
# 端到端驗收（全部假資料）：實際執行檔＋Ingest Service＋一次性 PostgreSQL。
# 用法：bash dev/e2e_upload.sh <尚不存在的暫存目錄>（PATH 上的 python 須已安裝 ingest/requirements.txt；先 tauri build --debug）
set -u
cd "$(dirname "$0")/.."
W=$(cygpath -m "${1:?}"); [ -e "$W" ] && { echo "目錄已存在：$W"; exit 2; }
mkdir -p "$W/data" "$W/empty" "$W/logs" "$W/home/AppData/Local" "$W/home/AppData/Roaming"
ING=$(cd ../agent-monitor-web/ingest && pwd)
PG=amw-ingest-e2e; MOCKPORT=8112; APP=; SRV=
cleanup() {
  [ -n "$APP" ] && taskkill //F //T //PID "$(cat /proc/$APP/winpid 2>/dev/null)" >/dev/null 2>&1
  [ -n "$SRV" ] && server_stop
  docker rm -f $PG >/dev/null 2>&1
}
# venv 的 python 會再開子程序，須結束整個程序樹
server_stop() { taskkill //F //T //PID "$(cat /proc/$SRV/winpid)" >/dev/null 2>&1; wait $SRV 2>/dev/null; SRV=; }
trap cleanup EXIT
source "$ING/tests/dev_db.sh" $PG 55442 || exit 1
sql() { docker exec -i $PG psql -tA -U postgres -d agent_monitor -c "$1" | tr -d '\r'; }
lsql() { python - "$W/data/agentinsight.db" "$1" <<'PY'
import sqlite3, sys
c = sqlite3.connect(sys.argv[1], timeout=30)
r = c.execute(sys.argv[2]).fetchall(); c.commit()
print('|'.join(str(x) for x in r[0]) if r else '')
PY
}
HOST=$(python -c "import socket;print(socket.gethostname())"); WHO=$(python -c "import getpass;print(getpass.getuser())")
TOKEN=$(python "$ING/issue_token.py" --tokens "$W/tokens.json" --hostname "$HOST" --os-user "$WHO" | tail -1 | tr -d '\r')
server() { (cd "$ING" && AMW_INGEST_DB_PORT=55442 INGEST_TOKENS_FILE="$W/tokens.json" exec python -m uvicorn app.main:app_factory --factory --host 127.0.0.1 --port $MOCKPORT >>"$W/ingest.log" 2>&1) & SRV=$!; sleep 3; }
export AGENT_INSIGHT_DATA_DIR="$W/data" AGENT_INSIGHT_CONFIG="$W/config.json" WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333
node dev/make_config.mjs "$W/config.json" http://127.0.0.1:$MOCKPORT "$TOKEN" demo-password
node -e "const [f,l,e]=process.argv.slice(1),fs=require('fs'),c=JSON.parse(fs.readFileSync(f));c.scan.projectsDir=l;for(const k of ['codexDir','geminiDir','antigravityDir','copilotDir'])c.scan[k]=e;fs.writeFileSync(f,JSON.stringify(c))" "$W/config.json" "$W/logs" "$W/empty"
app_start() { USERPROFILE="$W/home" src-tauri/target/debug/agent-insight.exe 2>>"$W/app.log" & APP=$!; sleep 8; }
app_stop() { taskkill //F //T //PID "$(cat /proc/$APP/winpid)" >/dev/null 2>&1; wait $APP 2>/dev/null; APP=; sleep 3; }
ev() { node dev/cdp.mjs eval "(async()=>{const inv=window.__TAURI_INTERNALS__.invoke;$1})()"; }
wait_sent() { for _ in $(seq 40); do [ "$(lsql 'SELECT count(*) FROM outbox WHERE sent_at IS NULL')" = 0 ] && return 0; sleep 1; done; return 1; }
pg_counts() { sql "SELECT (SELECT count(*) FROM public.session),(SELECT count(*) FROM public.message),(SELECT count(*) FROM public.message_part),(SELECT count(*) FROM public.usage),(SELECT count(*) FROM public.tool_call)"; }
local_counts() { lsql "SELECT (SELECT count(*) FROM session),(SELECT count(*) FROM message),(SELECT count(*) FROM message_part),(SELECT count(*) FROM usage),(SELECT count(*) FROM tool_call)"; }

server; app_start
# 開啟本機保存，才能驗證這些內容不會送出
lsql "INSERT INTO app_setting (key,value) VALUES ('keep.toolResults','2000-01-01T00:00:00.000Z'),('keep.thinking','2000-01-01T00:00:00.000Z') ON CONFLICT(key) DO UPDATE SET value=excluded.value" >/dev/null
python dev/ui_fixture.py "$W/logs" 初始
ev "await inv('start_scan',{full:false});" >/dev/null; sleep 3
wait_sent; echo "(a) 正常上報：待送=$(lsql 'SELECT count(*) FROM outbox WHERE sent_at IS NULL') 本機=$(local_counts) PG=$(pg_counts)"
ev "await inv('set_category',{sessionId:'demo-session',category:'Data Analysis'});" >/dev/null

server_stop
python dev/ui_fixture.py "$W/logs" 追加
ev "await inv('start_scan',{full:false});" >/dev/null; sleep 8
echo "(b) 斷線佇列：閘門=$(ev "return (await inv('get_gate')).state") 待送=$(lsql 'SELECT count(*) FROM outbox WHERE sent_at IS NULL') 本機=$(local_counts) PG=$(pg_counts) 保存結果=$(lsql 'SELECT count(*) FROM tool_result')"

server; ev "await inv('retry_gate');" >/dev/null
wait_sent; echo "(c) 恢復補傳：待送=$(lsql 'SELECT count(*) FROM outbox WHERE sent_at IS NULL') 本機=$(local_counts) PG=$(pg_counts)"

BEFORE=$(pg_counts)
lsql "UPDATE outbox SET sent_at=NULL" >/dev/null
wait_sent; sleep 2; echo "(d) 冪等重送：重送前=$BEFORE 重送後=$(pg_counts) 待送=$(lsql 'SELECT count(*) FROM outbox WHERE sent_at IS NULL')"

echo "(e) 同步前費用：$(ev "const t=(await inv('get_token_stats',{range:'all'})).data.totals;return [t.costAvailable,t.costUsd]")"
sql "INSERT INTO public.model_price (model,input_per_mtok,output_per_mtok,cache_write_per_mtok,cache_read_per_mtok,effective_from) VALUES ('demo-model',10,100,0,0,'2000-01-01')" >/dev/null
app_stop; app_start; sleep 4
echo "(e) 同步後費用（預期 0.084）：$(ev "const t=(await inv('get_token_stats',{range:'all'})).data.totals;return [t.costAvailable,t.costUsd]")"

docker exec $PG pg_dump -U postgres -d agent_monitor --data-only -n public > "$W/pg.sql"
for m in "免運門檻" "先看金額計算" "啟用前的結果" "很長的輸出" "Data Analysis" "DemoSecret123"; do echo "(f) PG 含「$m」的行數：$(grep -c "$m" "$W/pg.sql")"; done
echo "(f) 本機保存 thinking=$(lsql 'SELECT count(*) FROM thinking') 結果=$(lsql 'SELECT count(*) FROM tool_result') 類別=$(lsql 'SELECT category FROM session')"

echo '{"tokens": []}' > "$W/tokens.json"
lsql "UPDATE outbox SET sent_at=NULL" >/dev/null; sleep 20
echo "撤銷 Token：閘門=$(ev "return (await inv('get_gate')).state") 掃描指令=$(ev "return (await inv('start_scan',{full:false})).error?.code") 待送=$(lsql 'SELECT count(*) FROM outbox WHERE sent_at IS NULL')"
app_stop
echo "明文 Token 出現於本機資料庫／日誌：$(cat "$W"/data/agentinsight.db* "$W"/app.log "$W"/ingest.log 2>/dev/null | grep -a -c -F -- "$TOKEN")"
