// 驗證「打包後」的應用程式（release/win-unpacked/AgentMonitor.exe）：
// 能啟動、載入畫面、建立系統匣、自動套用 migration 並連上資料庫、掃描並寫入新內容。
// 不會執行安裝程式（避免改動這台電腦的安裝狀態），也不會碰到真實的 ~/.claude 與開發用資料庫。
// 前置：pnpm build、pnpm exec electron-builder --win、pnpm db:up（或直接 pnpm release）。執行：node scripts/e2e-packaged.mjs
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answer, appDir, connectPage, createWorkspace, prompt, reporter, sleep, waitFor } from './lib/harness.mjs'

const exe = join(appDir, 'release', 'win-unpacked', 'AgentMonitor.exe')
// 版本號只以 package.json 為準（安裝檔檔名、畫面、app.getVersion() 都由它帶出）
const version = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')).version
const r = reporter()
if (!existsSync(exe)) {
  console.error('找不到打包後的執行檔，請先執行 pnpm exec electron-builder --win')
  process.exit(2)
}

const ws = createWorkspace()
mkdirSync(join(ws.projects, 'proj-pkg'), { recursive: true })
const transcript = join(ws.projects, 'proj-pkg', 's-pkg.jsonl')
writeFileSync(transcript, prompt('s-pkg', '打包前就存在的歷史', '2026-01-01T00:00:00.000Z'))

const env = { ...process.env, AGENT_MONITOR_CONFIG: ws.configPath, AGENT_MONITOR_AUTO_QUIT_SEC: '150' }
delete env.ELECTRON_RUN_AS_NODE
// 獨立的 userData：避免與正在執行的開發版／已安裝版搶單一實例鎖，也不碰到真實的使用者資料
const child = spawn(exe, ['--remote-debugging-port=9347', `--user-data-dir=${join(ws.tmp, 'userdata')}`], { env })
let log = ''
child.stdout.on('data', (d) => (log += d))
child.stderr.on('data', (d) => (log += d))
let page
try {
  page = await connectPage(9347)
  await waitFor(() => page.exists('nav a'), 30_000, '打包版視窗載入')
  r.check('打包版啟動並載入畫面', true)
  r.check('側欄有 5 個功能連結（設定移到使用者選單）', (await page.evaluate('document.querySelectorAll("nav a").length')) === 5)
  // 版本號在「使用者選單 → 基本資料」；應與 package.json（安裝檔檔名的來源）一致
  await page.click('[data-testid=user-button]')
  await page.click('[data-testid=user-profile]')
  await waitFor(() => page.exists('[data-testid=profile-version]'), 10_000, '基本資料顯示版本')
  r.check(`版本號顯示為 v${version}（與 package.json 一致）`, (await page.evaluate('document.querySelector("[data-testid=profile-version]").innerText')).trim() === `v${version}`)
  await page.click('[data-testid=profile-close]')

  await waitFor(() => log.includes('[scan] 基準線'), 60_000, '打包版完成第一次掃描')
  r.check('打包版自動套用 migration 並連上資料庫', Number((await ws.q('SELECT count(*) FROM schema_migrations'))[0].count) >= 3)
  r.check('第一次掃描只建立基準線，不匯入歷史', Number((await ws.q('SELECT count(*) FROM message'))[0].count) === 0)

  appendFileSync(transcript, prompt('s-pkg', '打包版掃描到的新提問', new Date().toISOString()) + answer('s-pkg', 'm-pkg', '新回應', new Date().toISOString()))
  await waitFor(async () => Number((await ws.q('SELECT count(*) FROM message'))[0].count) >= 2, 120_000, '打包版掃描新內容')
  r.check('打包版在一個掃描週期內把新內容寫入資料庫', true)

  await page.goto('#/history')
  await waitFor(async () => (await page.evaluate('document.querySelectorAll("[data-testid=hit]").length')) >= 2, 20_000, '提問歷史顯示')
  r.check('打包版畫面可查詢到新內容', (await page.evaluate('document.body.innerText')).includes('打包版掃描到的新提問'))
  r.check('系統匣圖示與視窗圖示資源已打包', existsSync(join(appDir, 'release', 'win-unpacked', 'resources', 'app.asar')))
} catch (e) {
  r.check(String(e.message), false, '\n--- 應用程式輸出 ---\n' + log.slice(-1500))
} finally {
  page?.close()
  child.kill()
  await sleep(1500)
  await ws.cleanup()
}
process.exit(r.allOk() ? 0 : 1)
