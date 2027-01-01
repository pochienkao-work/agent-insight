// 真實瀏覽器對真實前後端（vite preview → uvicorn → 示範資料庫 amw_demo）的端到端檢查與截圖。
// 準備：1) backend/.venv/Scripts/python scripts/demo_db.py create
//       2) 以 AMW_DB_NAME=amw_demo 啟動後端（port 8765）：python -m uvicorn app.main:app_factory --factory --port 8765
//       3) frontend：pnpm build，再 AMW_API_TARGET=http://127.0.0.1:8765 pnpm exec vite preview --port 4173
//       4) 本目錄 pnpm install；設 DEFAULT_PW（AgentMonitor 預設管理者密碼＝admin 的初始密碼）後執行 node e2e-browser.mjs
// 環境變數：E2E_BASE（預設 http://localhost:4173）、BROWSER_PATH（預設 Windows 的 Edge）、E2E_OUT（截圖目錄，預設 scripts/out）
// 完成後：demo_db.py drop。示範資料庫每次都要重建（腳本會建立使用者）。
import puppeteer from 'puppeteer-core'
import { mkdirSync } from 'node:fs'

const BASE = process.env.E2E_BASE || 'http://localhost:4173'
const OUT = (process.env.E2E_OUT || new URL('./out/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).replace(/\/?$/, '/')
mkdirSync(OUT, { recursive: true })
const DEFAULT_PW = process.env.DEFAULT_PW
const results = []
const errors = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`) }

const browser = await puppeteer.launch({
  executablePath: process.env.BROWSER_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  args: ['--no-sandbox']
})

async function newPage(dark = false) {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  await page.setViewport({ width: 1360, height: 900 })
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }])
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  return { page, ctx }
}
const shot = async (page, name) => { await page.screenshot({ path: `${OUT}${name}.png`, fullPage: true }) }
const wait = (page, sel, t = 8000) => page.waitForSelector(sel, { timeout: t })
const text = (page) => page.evaluate(() => document.body.innerText)
const path = (page) => page.evaluate(() => location.pathname + location.search)
async function login(page, account, pw) {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0' })
  await page.type('[data-testid="login-account"]', account)
  await page.type('[data-testid="login-password"]', pw)
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }).catch(() => {}), page.click('[data-testid="login-submit"]')])
  await new Promise((r) => setTimeout(r, 600))
}
async function go(page, p) { await page.goto(`${BASE}${p}`, { waitUntil: 'networkidle0' }); await new Promise((r) => setTimeout(r, 400)) }

try {
  // ---- 未登入 ----
  let { page } = await newPage()
  await go(page, '/projects')
  check('未登入造訪受保護頁面導向登入頁並記住原頁面', (await path(page)).startsWith('/login') && decodeURIComponent(await path(page)).includes('redirect=/projects'), await path(page))
  await shot(page, '01-login')

  // ---- 錯誤密碼 ----
  await page.type('[data-testid="login-account"]', 'admin')
  await page.type('[data-testid="login-password"]', 'wrong-password')
  await page.click('[data-testid="login-submit"]')
  await wait(page, '[data-testid="login-error"]')
  check('錯誤密碼顯示統一訊息並停留在登入頁', (await text(page)).includes('帳號或密碼不正確') && (await path(page)).startsWith('/login'))

  // ---- admin 登入（預設密碼，導回原頁面）----
  await page.$eval('[data-testid="login-account"]', (e) => (e.value = ''))
  await page.type('[data-testid="login-account"]', 'admin')
  await page.type('[data-testid="login-password"]', DEFAULT_PW)
  await page.click('[data-testid="login-submit"]')
  await page.waitForFunction(() => location.pathname === '/projects', { timeout: 8000 }).catch(() => {})
  check('登入後導回原本要去的頁面（/projects）', (await path(page)) === '/projects', await path(page))
  check('預設密碼提示橫幅出現', await page.$('[data-testid="default-password-banner"]'))
  check('管理者看得到「系統管理」選單', (await page.$('[data-testid="nav-section-admin"]')) && (await page.$('[data-testid="nav-admin-users"]')))

  await go(page, '/today')
  await shot(page, '02-admin-today')
  const todayText = await text(page)
  check('管理者今日總覽顯示資料（含電腦／帳號欄）', todayText.includes('電腦／帳號') || todayText.includes('HOST-'), '')
  for (const [p, name] of [['/projects', '03-admin-projects'], ['/skills', '04-admin-skills'], ['/conversations', '05-admin-conversations'], ['/admin/stats', '07-admin-stats'], ['/admin/users', '08-admin-users'], ['/admin/machines', '09-admin-machines'], ['/password', '10-password']]) {
    await go(page, p)
    check(`管理者可開啟 ${p}`, (await path(page)) === p && !(await text(page)).includes('此畫面尚在建置中'), await path(page))
    await shot(page, name)
  }
  await go(page, '/admin/stats')
  const stats = await text(page)
  check('全體統計：彙總含所有示範使用者（HOST-A、HOST-B）', stats.includes('HOST-A') && stats.includes('HOST-B'))
  check('全體統計：未對應的使用紀錄被提示', stats.includes('尚未對應'))

  // ---- 變更 admin 預設密碼 ----
  await go(page, '/password')
  await page.type('[data-testid="pw-current"]', DEFAULT_PW)
  await page.type('[data-testid="pw-new"]', 'Admin-New-Pass-1')
  await page.type('[data-testid="pw-confirm"]', 'Admin-New-Pass-1')
  await page.click('[data-testid="pw-submit"]')
  await wait(page, '[data-testid="pw-ok"]')
  await new Promise((r) => setTimeout(r, 500))
  check('admin 變更密碼成功且預設密碼提示消失', !(await page.$('[data-testid="default-password-banner"]')))

  // ---- 透過畫面建立使用者與對應 ----
  await go(page, '/admin/users')
  for (const [acct, name] of [['alice', '愛麗絲'], ['bob', '鮑伯'], ['carol', '卡蘿']]) {
    await page.click('[data-testid="user-create"]')
    await wait(page, '[data-testid="create-dialog"]')
    await page.type('[data-testid="create-account"]', acct)
    await page.type('[data-testid="create-name"]', name)
    await page.type('[data-testid="create-password"]', `${acct}-init`)
    await page.click('[data-testid="create-submit"]')
    await page.waitForFunction((a) => !!document.querySelector(`[data-testid="user-row-${a}"]`), { timeout: 8000 }, acct)
  }
  check('透過畫面新增 3 位使用者', (await page.$$('[data-testid="user-table"] tbody tr')).length === 4)
  await shot(page, '11-users-created')

  // 重複帳號
  await page.click('[data-testid="user-create"]')
  await wait(page, '[data-testid="create-dialog"]')
  await page.type('[data-testid="create-account"]', 'ALICE')
  await page.type('[data-testid="create-password"]', 'whatever')
  await page.click('[data-testid="create-submit"]')
  await wait(page, '[data-testid="form-error"]')
  check('重複帳號（不分大小寫）被拒並顯示訊息', (await text(page)).includes('此帳號已存在'))
  await page.keyboard.press('Escape')
  await page.evaluate(() => document.querySelector('[data-testid="create-dialog"] .btn:not(.primary)')?.click())

  // 對應：用「資料庫中出現過」清單指派
  await go(page, '/admin/machines')
  const selectUser = async (account) => {
    const val = await page.evaluate((a) => [...document.querySelectorAll('[data-testid="user-select"] option')].find((o) => o.textContent.includes(`（${a}）`))?.value, account)
    await page.select('[data-testid="user-select"]', val)
  }
  const assign = async (host, osu, account) => {
    const row = await page.$(`[data-testid="known-${host}-${osu}"]`)
    const val = await page.evaluate((r, a) => [...r.querySelectorAll('[data-testid="assign-select"] option')].find((o) => o.textContent.trim() === a)?.value, row, account)
    await (await row.$('[data-testid="assign-select"]')).select(val)
    await (await row.$('[data-testid="assign-submit"]')).click()
    await page.waitForFunction((h, o) => !document.querySelector(`[data-testid="known-${h}-${o}"] [data-testid="known-unmapped"]`), { timeout: 8000 }, host, osu)
  }
  await assign('HOST-A', 'alice', 'alice')
  await assign('HOST-A', 'bob', 'bob')
  check('從資料庫清單指派（電腦, 帳號）給使用者', true)
  // 手動新增 carol 的對應（大小寫不同）
  await selectUser('carol')
  await page.type('[data-testid="add-host"]', 'host-b')
  await page.type('[data-testid="add-osuser"]', 'CAROL')
  await page.click('[data-testid="add-submit"]')
  await page.waitForFunction(() => !!document.querySelector('[data-testid="machine-table"]'), { timeout: 8000 })
  check('手動新增對應（大小寫不同仍視為同一組）', (await text(page)).includes('host-b'))
  // 衝突
  await selectUser('bob')
  await page.type('[data-testid="add-host"]', 'HOST-B')
  await page.type('[data-testid="add-osuser"]', 'carol')
  await page.click('[data-testid="add-submit"]')
  await wait(page, '[data-testid="action-error"]')
  check('同一組（電腦, 帳號）對應給第二位使用者被拒並指出目前歸屬', (await page.$eval('[data-testid="action-error"]', (e) => e.textContent)).includes('carol'))
  await shot(page, '12-machines-mapped')

  // 管理者範圍篩選
  await go(page, '/today')
  await page.waitForSelector('[data-testid="scope-user"]')
  const aliceVal = await page.evaluate(() => [...document.querySelectorAll('[data-testid="scope-user"] option')].find((o) => o.textContent.includes('（alice）'))?.value)
  await page.select('[data-testid="scope-user"]', aliceVal)
  await new Promise((r) => setTimeout(r, 800))
  const scoped = await text(page)
  check('管理者範圍篩選到 alice：只剩 alice 的資料', scoped.includes('HOST-A／alice') && !scoped.includes('HOST-B／carol') && !scoped.includes('HOST-A／bob'))
  await shot(page, '13-admin-scoped-alice')

  // 全體統計：依使用者拆分
  await go(page, '/admin/stats')
  const st = await text(page)
  check('全體統計依使用者拆分顯示 alice、bob、carol', ['alice', 'bob', 'carol'].every((a) => st.includes(a)))
  await shot(page, '14-admin-stats-final')
  await ctxClose(page)

  // ---- 一般使用者 alice ----
  const u = await newPage()
  await login(u.page, 'alice', 'alice-init')
  check('alice 登入後在首頁', (await path(u.page)) === '/today', await path(u.page))
  check('alice 看不到「系統管理」選單與範圍篩選', !(await u.page.$('[data-testid="nav-section-admin"]')) && !(await u.page.$('[data-testid="scope-filter"]')))
  await shot(u.page, '15-alice-today')
  const alText = await text(u.page)
  check('alice 只看到自己的資料（不含 bob、carol 的專案）', alText.includes('alice') && !alText.includes('bob-proj') && !alText.includes('carol') && !alText.includes('HOST-B'))
  await go(u.page, '/my-computer')
  check('「我的電腦」顯示 alice 所屬的電腦與帳號', (await text(u.page)).includes('HOST-A') && (await text(u.page)).includes('alice'))
  await shot(u.page, '16-alice-my-computer')
  await go(u.page, '/admin/users')
  check('alice 直接輸入管理網址被導回首頁', (await path(u.page)) === '/today', await path(u.page))
  const api403 = await u.page.evaluate(async () => (await fetch('/api/admin/users')).status)
  check('alice 直接呼叫管理 API 回 403', api403 === 403, String(api403))
  const bobSession = await u.page.evaluate(async () => (await fetch('/api/data/sessions/S-BOB-1')).status)
  check('alice 直接開 bob 的 session 回 404', bobSession === 404, String(bobSession))
  const widen = await u.page.evaluate(async () => (await fetch('/api/data/stats/tokens?hostname=HOST-B')).status)
  check('alice 用參數擴大範圍被拒（403）', widen === 403, String(widen))
  await go(u.page, '/conversations')
  await u.page.type('[data-testid="search-input"]', '祕密')
  await u.page.click('[data-testid="search-button"]')
  await new Promise((r) => setTimeout(r, 600))
  check('alice 搜尋 bob 的關鍵字沒有結果', (await text(u.page)).includes('沒有符合的內容'))
  await go(u.page, '/history')
  check('舊網址 /history 導向對話紀錄', (await path(u.page)) === '/conversations', await path(u.page))
  await u.page.click('[data-testid^="session-S"]')
  await wait(u.page, '[data-testid="detail-msg"]')
  await shot(u.page, '17-alice-conversation-detail')
  // alice 自行改密碼
  await go(u.page, '/password')
  await u.page.type('[data-testid="pw-current"]', 'alice-init')
  await u.page.type('[data-testid="pw-new"]', 'alice-mine-1')
  await u.page.type('[data-testid="pw-confirm"]', 'alice-mine-1')
  await u.page.click('[data-testid="pw-submit"]')
  await wait(u.page, '[data-testid="pw-ok"]')
  check('alice 自行變更密碼成功', true)
  // 登出
  await u.page.click('[data-testid="user-button"]')
  await u.page.click('[data-testid="user-logout"]')
  await u.page.waitForFunction(() => location.pathname.startsWith('/login'), { timeout: 8000 })
  check('登出後回到登入頁，再按上一頁不會看到資料', true)
  await u.page.goBack()
  await new Promise((r) => setTimeout(r, 600))
  check('登出後回上一頁仍在登入頁', (await path(u.page)).startsWith('/login'), await path(u.page))
  await ctxClose(u.page)

  // ---- 忘記密碼：管理者重設 → bob 用新密碼登入 ----
  const a2 = await newPage()
  await login(a2.page, 'admin', 'Admin-New-Pass-1')
  await go(a2.page, '/admin/users')
  await a2.page.click('[data-testid="user-row-bob"] [data-testid="user-reset"]')
  await wait(a2.page, '[data-testid="reset-dialog"]')
  await a2.page.type('[data-testid="reset-password"]', 'bob-reset-1')
  await a2.page.click('[data-testid="reset-submit"]')
  await wait(a2.page, '[data-testid="notice"]')
  check('管理者重設 bob 的密碼', (await text(a2.page)).includes('已重設 bob'))
  // 停用 carol 並刪除確認
  await a2.page.click('[data-testid="user-row-carol"] [data-testid="user-toggle"]')
  await wait(a2.page, '[data-testid="confirm-dialog"]')
  await a2.page.click('[data-testid="confirm-ok"]')
  await a2.page.waitForFunction(() => document.querySelector('[data-testid="user-row-carol"] [data-testid="user-status"]')?.textContent.includes('停用'), { timeout: 8000 })
  check('管理者停用 carol', true)
  await shot(a2.page, '18-users-after-actions')
  await ctxClose(a2.page)
  const b = await newPage()
  await login(b.page, 'bob', 'bob-reset-1')
  check('bob 以重設後的密碼登入', (await path(b.page)) === '/today')
  await ctxClose(b.page)
  const c = await newPage()
  await login(c.page, 'carol', 'carol-init')
  check('被停用的 carol 無法登入', (await path(c.page)).startsWith('/login') && (await text(c.page)).includes('帳號或密碼不正確'))
  await ctxClose(c.page)

  // ---- 深色模式截圖 ----
  const d = await newPage(true)
  await login(d.page, 'admin', 'Admin-New-Pass-1')
  for (const [p, name] of [['/today', '20-dark-today'], ['/admin/stats', '21-dark-admin-stats'], ['/admin/users', '22-dark-admin-users'], ['/admin/machines', '23-dark-admin-machines']]) {
    await go(d.page, p)
    await shot(d.page, name)
  }
  await ctxClose(d.page)
  const dl = await newPage(true)
  await go(dl.page, '/login')
  await shot(dl.page, '24-dark-login')
  await ctxClose(dl.page)
} catch (e) {
  check('腳本未預期中斷', false, e.stack || String(e))
} finally {
  await browser.close()
}

async function ctxClose(page) { await page.browserContext().close() }

const real = errors.filter((e) => !/Failed to load resource: the server responded with a status of (401|403|404|409)/.test(e))
check('瀏覽器主控台沒有非預期的錯誤', real.length === 0, real.slice(0, 5).join(' | '))
const failed = results.filter((r) => !r.ok)
console.log(`\n共 ${results.length} 項，失敗 ${failed.length} 項`)
process.exit(failed.length ? 1 : 0)
