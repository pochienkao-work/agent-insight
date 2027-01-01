#!/usr/bin/env bash
# 開發驗收：單一執行個體，以及與執行中的 AgentMonitor 並存。全部用暫存目錄；不啟動、不停止 AgentMonitor。
# 用法：bash dev/coexist.sh <尚不存在的暫存目錄>
set -u
cd "$(dirname "$0")/.."
W=$(cygpath -m "${1:?}"); [ -e "$W" ] && { echo "目錄已存在：$W"; exit 2; }
mkdir -p "$W/data" "$W/empty" "$W/home/AppData/Local" "$W/home/AppData/Roaming"
export AGENT_INSIGHT_DATA_DIR="$W/data" AGENT_INSIGHT_CONFIG="$W/config.json"
count() { tasklist //FI "IMAGENAME eq $1" //NH 2>/dev/null | grep -c "$1"; }
node dev/make_config.mjs "$W/config.json" http://127.0.0.1:8114 good-token demo-password
node -e "const [f,e]=process.argv.slice(1),fs=require('fs'),c=JSON.parse(fs.readFileSync(f));for(const k of ['projectsDir','codexDir','geminiDir','antigravityDir','copilotDir'])c.scan[k]=e;fs.writeFileSync(f,JSON.stringify(c))" "$W/config.json" "$W/empty"
echo "啟動前：AgentMonitor=$(count AgentMonitor.exe) AgentInsight=$(count agent-insight.exe)"
USERPROFILE="$W/home" src-tauri/target/debug/agent-insight.exe 2>"$W/app.log" & APP=$!
sleep 6
echo "第一個執行個體：AgentInsight=$(count agent-insight.exe) AgentMonitor=$(count AgentMonitor.exe)"
USERPROFILE="$W/home" src-tauri/target/debug/agent-insight.exe 2>>"$W/app.log" & SECOND=$!
sleep 6
echo "再啟動一次後：AgentInsight=$(count agent-insight.exe)（第二個程序$(kill -0 $SECOND 2>/dev/null && echo 仍在執行 || echo 已結束)） AgentMonitor=$(count AgentMonitor.exe)"
taskkill //F //T //PID "$(cat /proc/$APP/winpid)" >/dev/null 2>&1; wait $APP 2>/dev/null
sleep 3
echo "結束後：AgentInsight=$(count agent-insight.exe) AgentMonitor=$(count AgentMonitor.exe)"
echo "資料目錄：$(ls "$W/data" | tr '\n' ' ')"
