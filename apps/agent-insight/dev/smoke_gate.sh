#!/usr/bin/env bash
# 開發驗收：啟動閘門（未配置／Token 無效／通過／離線）。全部使用暫存目錄與假資料，不讀本機 Agent 紀錄。
# 用法：bash dev/smoke_gate.sh <暫存目錄>
set -u
cd "$(dirname "$0")/.."
W=$(cygpath -m "$1"); rm -rf "$W"; mkdir -p "$W/data" "$W/empty"
export AGENT_INSIGHT_DATA_DIR="$W/data" AGENT_INSIGHT_CONFIG="$W/config.json"
export WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333
EXE=src-tauri/target/debug/agent-insight.exe
run() { # $1=情境
  "$EXE" & APP=$!
  sleep 6
  echo "[$1] $(node dev/cdp.mjs eval "window.api.getGate().then(g=>g.state+' | '+(document.querySelector('[data-testid=gate-banner]')?.textContent.trim()||'(無橫幅)'))")"
  taskkill //F //T //PID "$(cat /proc/$APP/winpid)" >/dev/null 2>&1; wait $APP 2>/dev/null; sleep 3   # 結束整個程序樹（含 WebView2）
}
cfg() { node dev/make_config.mjs "$W/config.json" http://127.0.0.1:8111 "$1" smoke-password;
  node -e "const f=process.argv[1],fs=require('fs'),c=JSON.parse(fs.readFileSync(f));for(const k of ['projectsDir','codexDir','geminiDir','antigravityDir','copilotDir'])c.scan[k]=process.argv[2];fs.writeFileSync(f,JSON.stringify(c))" "$W/config.json" "$W/empty"; }
run 未配置
python dev/mock_ingest.py good-token 8111 & MOCK=$!
sleep 1
cfg bad-token;  run Token無效
cfg good-token; run 驗證通過
kill $MOCK; wait $MOCK 2>/dev/null
run 已驗證後斷線
cfg other-token; run 未驗證且斷線
