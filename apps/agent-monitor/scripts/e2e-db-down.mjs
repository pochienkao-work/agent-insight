// 端到端（真實畫面操作）：資料庫連不上時的行為。
// 流程：停掉資料庫容器 → 啟動應用程式 → 畫面顯示連線嘗試與「無法連線」 → 啟動資料庫 → 按「重新連線」→ 恢復並可正常載入。
// 注意：會暫時停止開發用資料庫容器 agent-monitor-db（結束時一定會重新啟動）。
// 前置：pnpm build、pnpm db:up。執行：node scripts/e2e-db-down.mjs
import { execSync } from 'node:child_process'
import { connectPage, createWorkspace, launchApp, reporter, sleep, waitFor } from './lib/harness.mjs'

const CONTAINER = 'agent-monitor-db'
const docker = (cmd) => execSync(`docker ${cmd}`, { stdio: 'pipe' }).toString()
const r = reporter()

// 資料庫停止時無法建立暫存資料庫，所以先建好工作區（建立設定檔即可，資料庫由應用程式啟動時建立）
const ws = createWorkspace()
let app
let page
let dbWasStopped = false
try {
  docker(`stop ${CONTAINER}`)
  dbWasStopped = true
  app = launchApp(ws.configPath, { debugPort: 9344 })
  page = await connectPage(9344)

  const banner = () => page.text('[data-testid=db-banner]')
  await waitFor(async () => (await banner())?.includes('正在連線資料庫'), 20_000, '顯示連線中提示')
  r.check('資料庫停止時畫面顯示「正在連線」與嘗試次數', /第 \d+ \/ 4 次嘗試/.test((await banner()) ?? ''))

  await waitFor(async () => (await banner())?.includes('無法連線'), 60_000, '顯示無法連線')
  const text = await banner()
  r.check('重試 3 次（共 4 次嘗試）仍失敗後顯示「無法連線」與處理建議', text.includes('已重試 4 次') && text.includes('Docker'), text.replace(/\s+/g, ' ').slice(0, 80))
  r.check('出現「重新連線」按鈕', await page.exists('[data-testid=db-banner] button'))
  r.check('應用程式沒有閃退，仍在執行', app.child.exitCode === null)

  await page.goto('#/today')
  await sleep(800)
  r.check('資料庫不可用時，畫面顯示錯誤提示而不是壞掉', (await page.text('[data-testid=load-error]'))?.includes('資料庫尚未就緒'))
  await page.openSettings()
  await sleep(800)
  r.check('設定畫面同樣顯示提示', (await page.text('[data-testid=load-error]'))?.includes('資料庫尚未就緒'))

  // 資料庫恢復後，由使用者按下「重新連線」
  docker(`start ${CONTAINER}`)
  dbWasStopped = false
  await waitFor(() => { try { return docker(`exec ${CONTAINER} pg_isready -U cm_admin`).includes('accepting') } catch { return false } }, 60_000, '資料庫恢復')
  await sleep(1000)
  await page.click('[data-testid=db-banner] button')
  await waitFor(async () => !(await page.exists('[data-testid=db-banner]')), 60_000, '橫幅消失')
  r.check('按「重新連線」後橫幅消失，連線恢復', true)
  await waitFor(() => page.exists('[data-testid=interval-input]'), 20_000, '設定畫面自動重新載入')
  r.check('停在錯誤狀態的畫面在連線恢復後自動重新載入', !(await page.exists('[data-testid=load-error]')))
  r.check('資料庫 migration 已套用到新建立的資料庫', Number((await ws.q(`SELECT count(*) FROM schema_migrations`))[0].count) >= 3)
} catch (e) {
  r.check(String(e.message), false, '\n--- 應用程式輸出 ---\n' + (app?.log ?? '').slice(-1500))
} finally {
  page?.close()
  app?.child.kill()
  await sleep(1500)
  if (dbWasStopped) docker(`start ${CONTAINER}`)
  await waitFor(() => { try { return docker(`exec ${CONTAINER} pg_isready -U cm_admin`).includes('accepting') } catch { return false } }, 60_000, '資料庫恢復').catch(() => {})
  await ws.cleanup().catch(() => {})
}
process.exit(r.allOk() ? 0 : 1)
