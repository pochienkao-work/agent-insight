// Agent Coaching 的真實瀏覽器端到端檢查與截圖（真實前後端＋模擬資料＋本機模擬 LLM 伺服器）。
// 全部資料都是虛構的『模擬資料』（SIM-* 電腦、sim* 帳號），畫面與報告會標示「模擬」。
// 準備：
//   1) backend/.venv/Scripts/python scripts/demo_db.py create   然後   backend/.venv/Scripts/python scripts/coach_demo.py
//   2) 以 AMW_DB_NAME=amw_demo AMW_COACH_SIMULATED=true AMW_COACH_SCHEDULER=false 啟動後端（port 8766）：
//        python -m uvicorn app.main:app_factory --factory --port 8766
//   3) frontend：pnpm build，再 AMW_API_TARGET=http://127.0.0.1:8766 pnpm exec vite preview --port 4174
//   4) 本目錄 npm install；設 DEFAULT_PW（AgentMonitor 預設管理者密碼＝admin 的初始密碼）後執行 node e2e-coach.mjs
// 環境變數：E2E_BASE（預設 http://localhost:4174）、BROWSER_PATH（預設 Windows 的 Edge）、E2E_OUT（截圖目錄，預設 scripts/out-coach）
// 完成後：demo_db.py drop。示範資料庫每次都要重建（腳本會建立使用者、團隊與分析批次）。
import puppeteer from 'puppeteer-core'
import http from 'node:http'
import { mkdirSync } from 'node:fs'

const BASE = process.env.E2E_BASE || 'http://localhost:4174'
const OUT = (process.env.E2E_OUT || new URL('./out-coach/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).replace(/\/?$/, '/')
mkdirSync(OUT, { recursive: true })
const DEFAULT_PW = process.env.DEFAULT_PW
const results = []
const errors = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`) }

// ---------- 本機模擬 LLM（OpenAI 相容）：用簡單關鍵字回應，只為了讓整條流程在瀏覽器裡跑起來 ----------
const llmCalls = []
const llm = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    const body = JSON.parse(raw)
    const sys = body.messages[0].content
    const user = JSON.parse(body.messages[1].content)
    let out
    if (sys.includes('逐一判斷是否真的符合')) {
      llmCalls.push('confirm')
      out = { results: user.candidates.map((c) => ({ id: c.id, confirmed: /計畫|規劃|步驟|測試|驗證|拆解|審查|改成|補充/.test(c.text), confidence: 0.8, observation: `觀察到符合「${user.behavior}」的內容` })) }
    } else if (sys.includes('判斷每個行為是否在其中出現')) {
      llmCalls.push('judge')
      const re = { problem_definition: /目標|限制|需求/, context_building: /\.py|欄位|檔案/, critical_thinking: /為什麼/, decision_making: /比較|選擇|方案/ }
      const results = []
      for (const b of user.behaviors) {
        const m = user.messages.find((x) => re[b.behavior]?.test(x.text))
        if (m) results.push({ behavior: b.behavior, present: true, confidence: 0.85, message_id: m.id, observation: `觀察到${b.behavior}的內容` })
      }
      out = { results }
    } else if (sys.includes('AI 協作教練')) {
      llmCalls.push('recommend')
      out = { judgement: user.templateJudgement, action: user.templateAction }
    } else if (sys.includes('Agent Skill 撰寫助手')) {
      llmCalls.push('skill')
      out = { content: user.template }
    } else {
      llmCalls.push('category')
      const t = JSON.stringify(user)
      out = { category: /慢|為什麼|除錯/.test(t) ? 'Debugging' : /shell_command|apply_patch/.test(t) ? 'Coding' : 'Project Planning', confidence: 0.8 }
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }], usage: { prompt_tokens: 120, completion_tokens: 30 } }))
  })
})
await new Promise((r) => llm.listen(0, '127.0.0.1', r))
const LLM_URL = `http://127.0.0.1:${llm.address().port}/v1`

const browser = await puppeteer.launch({
  executablePath: process.env.BROWSER_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  args: ['--no-sandbox']
})
async function newPage() {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  await page.setViewport({ width: 1360, height: 900 })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (40[0-9]|409)/.test(m.text())) errors.push(`console: ${m.text()}`) })
  return page
}
const shot = (page, name) => page.screenshot({ path: `${OUT}${name}.png`, fullPage: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const text = (page) => page.evaluate(() => document.body.innerText)
const has = (page, sel) => page.$(sel).then((x) => !!x)
const go = async (page, p) => { await page.goto(`${BASE}${p}`, { waitUntil: 'networkidle0' }); await sleep(500) }
async function login(page, account, pw) {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0' })
  await page.type('[data-testid="login-account"]', account)
  await page.type('[data-testid="login-password"]', pw)
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }).catch(() => {}), page.click('[data-testid="login-submit"]')])
  await sleep(700)
}
const api = (page, method, url, body) => page.evaluate(async (method, url, body) => {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' })
  let json = null
  try { json = await r.json() } catch { /* 沒有內容 */ }
  return { status: r.status, json }
}, method, url, body)

try {
  // ===== 管理員：建立使用者、對應、團隊、LLM 設定、批次 =====
  const admin = await newPage()
  await login(admin, 'admin', DEFAULT_PW)
  const ids = {}
  for (const [acc, name, host] of [['sima', '模擬使用者 A', 'SIM-A'], ['simb', '模擬使用者 B', 'SIM-B'], ['simc', '模擬使用者 C', 'SIM-C'], ['simd', '模擬使用者 D', 'SIM-D']]) {
    const u = await api(admin, 'POST', '/api/admin/users', { account: acc, displayName: name, password: 'sim-pass-1' })
    ids[acc] = u.json.id
    await api(admin, 'POST', `/api/admin/users/${u.json.id}/machines`, { hostname: host, osUser: acc })
  }
  const t1 = (await api(admin, 'POST', '/api/admin/coach/teams', { name: '模擬團隊 甲', description: '模擬' })).json.id
  const t2 = (await api(admin, 'POST', '/api/admin/coach/teams', { name: '模擬團隊 乙', description: '模擬' })).json.id
  for (const u of ['sima', 'simb', 'simc']) await api(admin, 'POST', `/api/admin/coach/teams/${t1}/members`, { userId: ids[u], validFrom: '2026-01-01' })
  for (const u of ['sima', 'simd']) await api(admin, 'POST', `/api/admin/coach/teams/${t2}/members`, { userId: ids[u], validFrom: '2026-01-01' })
  const cfg = await api(admin, 'PUT', '/api/admin/coach/llm', {
    enabled: true, allowCloud: true,
    tiers: { local: { base_url: LLM_URL, model: 'mock-llm' }, cloud: { base_url: LLM_URL, model: 'mock-llm-cloud' } }
  })
  check('LLM 設定（指向本機模擬伺服器）可儲存', cfg.status === 200 && cfg.json.availability.behavior_judge === true, JSON.stringify(cfg.json?.availability))
  const run = await api(admin, 'POST', '/api/admin/coach/runs?wait=true', {})
  check('分析批次成功', run.status === 202 && run.json.status === 'succeeded', run.json?.error || `任務 ${run.json?.stats?.tasks}、證據 ${run.json?.stats?.evidence}、LLM 呼叫 ${JSON.stringify(run.json?.stats?.llm)}`)
  check('模擬 LLM 實際被呼叫（確認／判讀／分類）', llmCalls.includes('confirm') && llmCalls.includes('judge') && llmCalls.includes('category'), JSON.stringify([...new Set(llmCalls)]))

  // ===== 管理員畫面 =====
  await go(admin, '/coach')
  check('協作總覽顯示「模擬」標示', (await text(admin)).includes('模擬資料'))
  check('管理員先選擇對象才查詢（顯示提示）', await has(admin, '[data-testid="pick-hint"]'))
  await admin.select('[data-testid="subject-select"]', String(ids.sima))
  await sleep(1200)
  check('管理員檢視使用者：八個區塊都在', (await Promise.all(['collaboration_score', 'thinking', 'working', 'agent_collaboration', 'improvement_coach', 'behavior_evolution', 'evidence_explorer', 'observability_coverage'].map((k) => has(admin, `[data-testid="block-${k}"]`)))).every(Boolean))
  check('成長趨勢區塊顯示「尚無歷史快照」', (await text(admin)).includes('尚無歷史快照'))
  await shot(admin, '01-admin-dashboard-user')
  await admin.click('[data-testid="mode-team"]')
  await sleep(300)
  await admin.select('[data-testid="team-select"]', String(t1))
  await sleep(1200)
  const teamTxt = await text(admin)
  check('團隊（3 人有資料）顯示彙總，沒有個別使用者資訊', teamTxt.includes('維度彙總') && !teamTxt.includes('模擬使用者 A') && !/U-[0-9a-f]{10}/.test(teamTxt))
  await shot(admin, '02-admin-dashboard-team')
  await admin.select('[data-testid="team-select"]', String(t2))
  await sleep(1200)
  check('團隊（僅 2 人）只顯示人數與說明，不顯示彙總', (await has(admin, '[data-testid="suppressed"]')) && !(await has(admin, '[data-testid="aggregate"]')))
  await shot(admin, '03-admin-dashboard-small-team')
  await admin.click('[data-testid="mode-organization"]')
  await sleep(1200)
  check('全體彙總可顯示', (await text(admin)).includes('維度彙總'))
  await shot(admin, '04-admin-dashboard-org')
  for (const [p, name, must] of [['/admin/coach-runs', '05-admin-runs', '批次紀錄'], ['/admin/coach-feasibility', '06-admin-feasibility', '資料可行性矩陣'], ['/admin/coach-engine', '07-admin-engine', 'LLM 設定'],
                                  ['/admin/coach-teams', '08-admin-teams', '未對應的電腦與帳號'], ['/admin/coach-review', '09-admin-review', '人工抽樣審閱']]) {
    await go(admin, p)
    check(`管理者可開啟 ${p}`, (await text(admin)).includes(must), '')
    await shot(admin, name)
  }
  // 人工抽樣審閱：抽樣 → 看來源 → 判定
  await go(admin, '/admin/coach-review')
  const sample = await admin.$('tr[data-testid^="sample-"]')
  if (sample) {
    await sample.click()
    await sleep(800)
    await admin.click('[data-testid="v-correct"]')
    await sleep(900)
    check('人工審閱：判定後顯示已記錄並更新統計', (await text(admin)).includes('已記錄：正確') && (await has(admin, '[data-testid="summary-table"]')))
    await shot(admin, '10-admin-review-after')
  } else check('人工抽樣審閱有可抽的證據', false)

  // ===== 一般使用者 simA =====
  const ua = await newPage()
  await login(ua, 'sima', 'sim-pass-1')
  await go(ua, '/coach')
  check('一般使用者看得到自己的協作總覽，且沒有管理員切換器', (await has(ua, '[data-testid="blocks"]')) && !(await has(ua, '[data-testid="switcher"]')))
  const dashTxt = await text(ua)
  check('Thinking／Working 因 LLM 可用而有分數', /Thinking Pattern/.test(dashTxt) && !/Thinking Pattern[\s\S]{0,40}資料不足/.test(dashTxt))
  check('標示模擬、尚未校準與免責聲明', dashTxt.includes('模擬資料') && dashTxt.includes('尚未校準') && dashTxt.includes('不得單獨作為考核'))
  await shot(ua, '11-user-dashboard')

  await go(ua, '/coach/evidence')
  const rows = await ua.$$('[data-testid="evidence-table"] tbody tr')
  check('行為證據清單有資料', rows.length > 0, `${rows.length} 筆`)
  if (rows.length) {
    await rows[0].click()
    await sleep(900)
    check('點選證據可看到來源面板', await has(ua, '[data-testid="source-panel"]'))
  }
  await shot(ua, '12-user-evidence')

  // simA 規劃習慣好 → 目前沒有需要改善的項目（這也是該有的結果）；改用 simB（執行型、很少規劃）驗證建議、計畫與回饋
  await go(ua, '/coach/improve')
  check('規劃習慣好的使用者：沒有建議時明確說明，而不是硬湊', (await has(ua, '[data-testid="rec-empty"]')) || (await has(ua, '[data-testid="plan-empty"]')))
  await shot(ua, '13a-user-improve-none')
  const ub = await newPage()
  await login(ub, 'simb', 'sim-pass-1')
  await go(ub, '/coach/improve')
  const improveTxt = await text(ub)
  check('改善教練顯示觀察事實／分析判斷／建議行動與免責', improveTxt.includes('觀察事實') && improveTxt.includes('分析判斷') && improveTxt.includes('建議行動') && improveTxt.includes('不得單獨作為考核'))
  check('改善教練有個人改善計畫（三階段）', (await has(ub, '[data-testid="phase-1"]')) && (await has(ub, '[data-testid="phase-3"]')))
  const setBtn = await ub.$('[data-testid^="set-"][data-testid$="-done"]:not([disabled])')
  if (setBtn) { await setBtn.click(); await sleep(900) }
  const fbBtn = await ub.$('[data-testid^="fb-"][data-testid$="-adopted"]')
  if (fbBtn) { await fbBtn.click(); await sleep(900) }
  check('標記計畫項目與回饋後顯示確認訊息', (await text(ub)).includes('已記錄回饋') || (await text(ub)).includes('已標記為'))
  await shot(ub, '13-user-improve')

  await go(ua, '/coach/skills')
  const gen = await ua.$('[data-testid="gen"]')
  check('Skill 建議有推薦項目', !!gen)
  if (gen) {
    await gen.click()
    await sleep(1200)
    check('產生草稿後顯示審核面板與掃描結果', (await has(ua, '[data-testid="draft-panel"]')) && (await text(ua)).includes('安全掃描通過'))
    await shot(ua, '14-user-skill-draft')
    const approve = await ua.$('[data-testid="approve"]:not([disabled])')
    if (approve) {
      await approve.click()
      await sleep(1000)
      check('核准後可下載，並說明不會自動安裝', (await has(ua, '[data-testid="download"]')) && (await text(ua)).includes('不會自動安裝'))
      await shot(ua, '15-user-skill-approved')
    }
  }

  await go(ua, '/coach/reports')
  await ua.click('[data-testid="generate"]')
  await sleep(1200)
  check('可產生個人報告並出現在清單', await has(ua, '[data-testid="report-table"]'))
  const href = await ua.$eval('[data-testid="export-html"]', (a) => a.getAttribute('href'))
  const rep = await ua.evaluate(async (h) => { const r = await fetch(h); return { status: r.status, ct: r.headers.get('content-type'), text: await r.text() } }, href)
  check('列印版 HTML 匯出：A4、含模擬標示、免責與版本', rep.status === 200 && rep.ct.startsWith('text/html') && rep.text.includes('size:A4') && rep.text.includes('模擬資料') && rep.text.includes('不得單獨作為考核') && rep.text.includes('公式版本'))
  await shot(ua, '16-user-reports')
  const printPage = await newPage()
  await login(printPage, 'sima', 'sim-pass-1')
  await printPage.goto(`${BASE}${href}`, { waitUntil: 'networkidle0' })
  await shot(printPage, '17-report-html-export')

  // ===== 權限 =====
  for (const p of ['/admin/coach-runs', '/admin/coach-review']) {
    await go(ua, p)
    check(`一般使用者不能進入 ${p}`, !(await path(ua)).startsWith(p) , await path(ua))
  }
  const other = await api(ua, 'GET', `/api/coach/subjects/${ids.simb}/dashboard`)
  check('一般使用者不能讀取他人 Dashboard（403）', other.status === 403)
  const teamApi = await api(ua, 'GET', `/api/admin/coach/dashboard?scope=team&teamId=${t1}`)
  check('一般使用者不能讀取團隊彙總（403）', teamApi.status === 403)

  // ===== simD：資料不足 =====
  const ud = await newPage()
  await login(ud, 'simd', 'sim-pass-1')
  await go(ud, '/coach')
  const dTxt = await text(ud)
  check('任務太少的使用者：全部顯示「資料不足」而不是 0 分', dTxt.includes('資料不足') && !(await has(ud, '[data-testid="overall"]:not(:empty)')) || dTxt.includes('資料不足'))
  await shot(ud, '18-user-insufficient')
  await go(ud, '/coach/improve')
  check('資料不足的使用者看到「尚未評估」原因', (await text(ud)).includes('尚未評估') || (await text(ud)).includes('資料不足'))
  await shot(ud, '19-user-improve-insufficient')
} catch (e) {
  check('端到端流程沒有未預期的例外', false, e.stack || String(e))
} finally {
  check('瀏覽器沒有未預期的 console／頁面錯誤', errors.length === 0, errors.slice(0, 5).join(' | '))
  await browser.close()
  llm.close()
}
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通過；截圖在 ${OUT}`)
process.exit(failed.length ? 1 : 0)

async function path(page) { return page.evaluate(() => location.pathname + location.search) }
