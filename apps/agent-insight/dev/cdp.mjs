// 開發驗收用：透過 WebView2 的 remote debugging 在畫面上執行運算式或截圖。
// 啟動程式前設定 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333
// 用法：node dev/cdp.mjs eval "<js>" | node dev/cdp.mjs shot <輸出.png>
import { writeFileSync } from 'node:fs'

const [mode, arg] = process.argv.slice(2)
const port = process.env.CDP_PORT || 9333
let page
for (let i = 0; i < 60 && !page; i++) {
  try {
    page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page')
  } catch {}
  if (!page) await new Promise((r) => setTimeout(r, 500))
}
if (!page) throw new Error('找不到畫面')
// 指令沒有回應時要失敗，不能讓驗收腳本無限等待
setTimeout(() => {
  console.log('"逾時：畫面指令沒有回應"')
  process.exit(1)
}, 60000).unref()
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let id = 0
const send = (method, params) =>
  new Promise((resolve) => {
    const n = ++id
    const on = (e) => {
      const m = JSON.parse(e.data)
      if (m.id === n) (ws.removeEventListener('message', on), resolve(m.result))
    }
    ws.addEventListener('message', on)
    ws.send(JSON.stringify({ id: n, method, params }))
  })
if (mode === 'shot') {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(arg, Buffer.from(r.data, 'base64'))
} else {
  const r = await send('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true })
  console.log(JSON.stringify(r.exceptionDetails?.exception?.description ?? r.result.value))
}
ws.close()
