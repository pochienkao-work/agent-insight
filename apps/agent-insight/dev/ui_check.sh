#!/usr/bin/env bash
# 開發驗收：合成紀錄＋假 Ingest，實際操作畫面並截圖。用法：bash dev/ui_check.sh <尚不存在的暫存目錄>
set -u
cd "$(dirname "$0")/.."
W=$(cygpath -m "${1:?}"); [ -e "$W" ] && { echo "目錄已存在：$W"; exit 2; }
mkdir -p "$W/data" "$W/empty" "$W/logs" "$W/shots" "$W/home/AppData/Local" "$W/home/AppData/Roaming"
export AGENT_INSIGHT_DATA_DIR="$W/data" AGENT_INSIGHT_CONFIG="$W/config.json"
export WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333
python dev/ui_fixture.py "$W/logs" 初始
node dev/make_config.mjs "$W/config.json" http://127.0.0.1:8111 good-token demo-password
node -e "const [f,l,e]=process.argv.slice(1),fs=require('fs'),c=JSON.parse(fs.readFileSync(f));c.scan.projectsDir=l;for(const k of ['codexDir','geminiDir','antigravityDir','copilotDir'])c.scan[k]=e;fs.writeFileSync(f,JSON.stringify(c))" "$W/config.json" "$W/logs" "$W/empty"
python dev/mock_ingest.py good-token 8111 >/dev/null 2>&1 & MOCK=$!
sleep 1
USERPROFILE="$W/home" src-tauri/target/debug/agent-insight.exe & APP=$!
sleep 7
ev() { node dev/cdp.mjs eval "(async()=>{const \$=(s)=>document.querySelector('[data-testid='+s+']');const wait=()=>new Promise(r=>setTimeout(r,700));const until=async(f)=>{for(let i=0;i<100&&!f();i++)await new Promise(r=>setTimeout(r,200));return f()};$1})()"; }
shot() { sleep 1; node dev/cdp.mjs shot "$W/shots/$1.png"; }
echo "未解鎖直接讀設定：$(ev "return (await window.__TAURI_INTERNALS__.invoke('get_settings')).error?.message")"
ev "\$('user-button')?.click();await wait();\$('user-settings').click();await wait();const i=\$('unlock-password');i.value='wrong';i.dispatchEvent(new Event('input'));\$('unlock-submit').click();await until(()=>\$('unlock-error'));return \$('unlock-error')?.textContent"
ev "const i=\$('unlock-password');i.value='demo-password';i.dispatchEvent(new Event('input'));\$('unlock-submit').click();await until(()=>\$('keep-toolResults'));return location.hash"
ev "\$('keep-toolResults').click();await wait();return !!\$('risk-dialog')"
shot 1-risk
ev "\$('risk-ack').click();await wait();\$('risk-confirm').click();await wait();\$('keep-thinking').click();await wait();\$('risk-ack').click();await wait();\$('risk-confirm').click();await wait();return [\$('keep-toolResults').checked,\$('keep-thinking').checked]"
python dev/ui_fixture.py "$W/logs" 追加
ev "\$('scan-now').click();await wait();await wait();return \$('scan-status').textContent"
shot 2-settings
ev "location.hash='#/conversations?session=demo-session';await wait();await wait();return [document.querySelectorAll('[data-testid=detail-msg]').length,!!\$('tool-input'),\$('files-card').querySelector('summary').textContent]"
shot 3-conversation
ev "\$('toggle-all').click();await wait();document.querySelector('[data-testid=detail]').scrollTop=9999;await wait();const t=[...document.querySelectorAll('[data-testid=tool-result]')].map(e=>e.textContent);return {results:t.map(x=>[x.length,x.slice(0,40)]),truncated:document.querySelectorAll('[data-testid=truncated]').length,secretShown:document.body.textContent.includes('DemoSecret123')}"
shot 4-expanded
echo "離開設定後重新上鎖：$(ev "return (await window.__TAURI_INTERNALS__.invoke('get_settings')).error?.message")"
ev "location.hash='#/settings';await wait();return location.hash"
taskkill //F //T //PID "$(cat /proc/$APP/winpid)" >/dev/null 2>&1; wait $APP 2>/dev/null
kill $MOCK; wait $MOCK 2>/dev/null
