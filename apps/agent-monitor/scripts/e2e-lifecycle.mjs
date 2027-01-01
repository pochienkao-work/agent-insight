// 端到端：視窗與行程的生命週期。
//   1. 單一執行個體：第二次啟動會立刻結束，並把既有視窗帶到前景
//   2. 關閉視窗只是縮到系統匣，程式仍在執行；再次啟動可叫回視窗
// 系統匣圖示的實際點擊無法在此自動化（原生選單），僅驗證圖示已建立（見 smoke）。
// 前置：pnpm build、pnpm db:up。執行：node scripts/e2e-lifecycle.mjs
import { execSync, spawn } from 'node:child_process'
import { join } from 'node:path'
import { appDir, connectPage, createWorkspace, launchApp, reporter, sleep, waitFor } from './lib/harness.mjs'


// 以作業系統層級判斷視窗是否可見：只有「可見」的最上層視窗才會有 MainWindowTitle，隱藏的視窗為空字串。
// 不依賴偵錯連線（視窗隱藏時分頁可能不回應偵錯指令）。
function windowVisible() {
  const ps = "(Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*agent-monitor*' -and $_.MainWindowTitle -eq 'AgentMonitor' } | Measure-Object).Count"
  return Number(execSync(`powershell -NoProfile -Command "${ps}"`).toString().trim()) > 0
}

// 模擬使用者按下視窗右上角的 X：對主視窗送出 WM_CLOSE（與原生關閉按鈕相同的路徑）
function clickCloseButton() {
  const ps = [
    "Add-Type -Namespace Win -Name U -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool PostMessage(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);'",
    "$p = Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*agent-monitor*' -and $_.MainWindowTitle -eq 'AgentMonitor' } | Select-Object -First 1",
    "if (-not $p) { 'no-window'; exit 1 }",
    "[Win.U]::PostMessage($p.MainWindowHandle, 0x0010, [System.IntPtr]::Zero, [System.IntPtr]::Zero) | Out-Null; 'sent'"
  ].join('; ')
  return execSync(`powershell -NoProfile -Command "${ps.replace(/"/g, '\\"')}"`).toString().trim()
}

const ws = createWorkspace()
const r = reporter()
let first
let page
try {
  first = launchApp(ws.configPath, { debugPort: 9345 })
  page = await connectPage(9345)
  await waitFor(() => page.exists('nav a'), 20_000, '主視窗載入')
  await waitFor(() => windowVisible(), 15_000, '視窗顯示')
  r.check('第一個執行個體啟動並顯示主視窗', windowVisible())

  // ---- 單一執行個體 ----
  const env = { ...process.env, AGENT_MONITOR_CONFIG: ws.configPath }
  delete env.ELECTRON_RUN_AS_NODE
  const second = spawn(join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.'], { cwd: appDir, env })
  const exit = await new Promise((resolve) => {
    const t = setTimeout(() => resolve('逾時'), 20_000)
    second.on('exit', (code) => { clearTimeout(t); resolve(code) })
  })
  if (exit === '逾時') second.kill()
  r.check('第二次啟動會立刻結束（單一執行個體）', exit === 0, `exit=${exit}`)
  r.check('第一個執行個體不受影響，仍在執行', first.child.exitCode === null)

  // ---- 關閉視窗只是縮到系統匣 ----
  r.check('送出視窗關閉（模擬按下 X）', clickCloseButton() === 'sent')
  await sleep(2000)
  r.check('關閉視窗後程式仍在執行（縮到系統匣）', first.child.exitCode === null)
  const targets = await (await fetch('http://127.0.0.1:9345/json')).json()
  r.check('視窗已隱藏而不是銷毀', !windowVisible() && targets.some((t) => t.type === 'page'), '作業系統層級看不到可見視窗，但頁面仍存在')
  r.check('隱藏期間背景工作持續（資料庫連線已就緒）', first.log.includes('DevTools') && Number((await ws.q('SELECT count(*) FROM schema_migrations'))[0].count) >= 3)

  // ---- 再次啟動叫回視窗 ----
  const third = spawn(join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.'], { cwd: appDir, env })
  await new Promise((resolve) => third.on('exit', resolve))
  await sleep(1000)
  await waitFor(() => windowVisible(), 10_000, '視窗回到前景')
  r.check('再次啟動會把隱藏的視窗帶回前景', windowVisible())
  r.check('叫回的視窗內容仍可操作（頁面沒有被銷毀）', await page.exists('nav a'))
} catch (e) {
  r.check(String(e.message), false, '\n--- 應用程式輸出 ---\n' + (first?.log ?? '').slice(-1200))
} finally {
  page?.close()
  first?.child.kill()
  await sleep(1500)
  await ws.cleanup()
}
process.exit(r.allOk() ? 0 : 1)
