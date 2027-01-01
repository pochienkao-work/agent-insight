#!/usr/bin/env bash
# 對帳：同一份本機紀錄快照，分別以 AgentMonitor 與 AgentInsight 掃描後比較彙總。
# 用法：bash dev/reconcile/run.sh <尚不存在的暫存目錄> [claude|all]
# 快照含本機對話紀錄：只放在暫存目錄，結束時刪除；AgentMonitor 端使用一次性 Docker PostgreSQL。
set -euo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
APP=$(cd "$(dirname "$0")/../.." && pwd)
W=$(cygpath -m "${1:?請指定暫存目錄}"); SCOPE=${2:-claude}; PORT=55439
[ -e "$W" ] && { echo "目錄已存在，請指定新的目錄：$W"; exit 2; }
mkdir -p "$W/home" "$W/am" "$W/out"
# 只刪除本腳本建立的快照與含內容的輸出
cleanup() { docker rm -f agent-insight-recon >/dev/null 2>&1 || true; rm -rf "${W:?}/home"; rm -f "${W:?}/out/am.json" "${W:?}/out/ai.json" "${W:?}/out/ai.db" "${W:?}/out/ai.db-wal" "${W:?}/out/ai.db-shm"; }
trap cleanup EXIT
trap 'exit 1' INT TERM

copy() { if [ -e "$HOME/$1" ]; then mkdir -p "$W/home/$(dirname "$1")"; cp -rp "$HOME/$1" "$W/home/$(dirname "$1")/" || echo "警告：$1 有檔案無法複製（使用中的鎖定檔），兩端以同一份快照比對"; fi; }
stamp() { echo "計時 $1：開始後 ${SECONDS}s"; }
copy .claude/projects
if [ "$SCOPE" = all ]; then
  copy .codex/sessions; copy .codex/session_index.jsonl
  for d in tmp antigravity antigravity-ide antigravity-cli; do copy ".gemini/$d"; done
  copy AppData/Roaming/Code/User/workspaceStorage
fi

stamp 複製快照完成
cp -r "$APP/../agent-monitor/src/." "$W/am/am"
cp "$APP/dev/reconcile/am-entry.ts" "$W/am/entry.ts"
echo '{"type":"module"}' > "$W/am/package.json"
(cd "$W/am" && npm install --silent --no-save pg@8 >/dev/null 2>&1)
(cd "$APP" && node_modules/.bin/vite build --ssr "$W/am/entry.ts" --outDir "$W/am/dist" --logLevel error --configLoader runner)

docker run -d --name agent-insight-recon -e POSTGRES_PASSWORD=recon-admin-pw -p 127.0.0.1:$PORT:5432 postgres:17 >/dev/null
for _ in $(seq 60); do docker exec agent-insight-recon pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done

(cd "$APP/src-tauri" && cargo build -q --release --example reconcile)
export USERPROFILE="$W/home" APPDATA="$W/home/AppData/Roaming"
stamp 建置完成
ENTRY=$(ls "$W/am/dist"/entry.* | head -1)
(cd "$W/am" && RECON_PG_PORT=$PORT RECON_OUT="$W/out/am.json" node "$ENTRY")
stamp AgentMonitor完成
"$APP/src-tauri/target/release/examples/reconcile.exe" "$W/out/ai.db" "$W/out/am.json" "$W/out/ai.json"
stamp AgentInsight完成
node "$APP/dev/reconcile/compare.mjs" "$W/out/am.json" "$W/out/ai.json"
