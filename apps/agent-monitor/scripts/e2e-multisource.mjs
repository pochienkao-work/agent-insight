// 端到端（真實畫面操作）：多 Agent 來源、Agent 切換器、使用者選單、資料庫連線設定。
// 使用隔離的暫存資料庫與假資料（Claude、Codex、Gemini），不會碰到真實的紀錄與開發用資料庫。
// 前置：pnpm build、pnpm db:up。執行：node scripts/e2e-multisource.mjs（SHOT_DIR=<資料夾> 可輸出截圖）
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answer, connectPage, createWorkspace, launchApp, line, prompt, reporter, sleep, waitFor } from './lib/harness.mjs'

const ws = createWorkspace()
const shots = process.env.SHOT_DIR
if (shots) mkdirSync(shots, { recursive: true })
const r = reporter()

// 時間間隔縮小，避免測試跨過本機午夜而讓「今日」落空
const ago = (n) => new Date(Date.now() - n * 6_000).toISOString()

// ---- 假資料：Claude
mkdirSync(join(ws.projects, 'proj-alpha'), { recursive: true })
writeFileSync(join(ws.projects, 'proj-alpha', 's-a.jsonl'),
  prompt('s-a', '幫我整理這週的用量', ago(60), { cwd: 'C:\\demo\\alpha' }) +
  answer('s-a', 'a1', '第一則回應', ago(55), { attributionSkill: 'demo', cwd: 'C:\\demo\\alpha' }, [1_000_000, 100_000, 0, 0], 'model-a') +
  answer('s-a', 'a2', '第二則回應', ago(50), { cwd: 'C:\\demo\\alpha' }, [400_000, 50_000, 0, 0], 'model-a'))

// ---- 假資料：Codex
const codexDir = join(ws.tmp, 'codex', '2026', '10', '19')
mkdirSync(codexDir, { recursive: true })
let ord = 0
const cl = (type, payload, ts) => line({ ordinal: ord++, timestamp: ts, type, payload })
const RID = 'aaaa0000-0000-0000-0000-000000000001'
writeFileSync(join(codexDir, `rollout-x-${RID}.jsonl`),
  cl('session_meta', { id: RID, session_id: RID, cwd: 'C:\\demo\\codex-proj', source: 'vscode' }, ago(45)) +
  cl('turn_context', { model: 'gpt-5.5', cwd: 'C:\\demo\\codex-proj' }, ago(45)) +
  cl('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '請修正這個測試' }] }, ago(44)) +
  cl('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的，我來看看' }] }, ago(43)) +
  cl('response_item', { type: 'function_call', name: 'shell_command', call_id: 'c1' }, ago(43)) +
  cl('response_item', { type: 'function_call', name: 'apply_patch', call_id: 'c2' }, ago(42)) +
  cl('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 800_000, cached_input_tokens: 300_000, output_tokens: 60_000, total_tokens: 860_000 }, total_token_usage: { total_tokens: 860_000 } } }, ago(42)))

// ---- 假資料：Gemini（只有提問，沒有 token）
const gDir = join(ws.tmp, 'gemini', 'gproj', 'chats')
mkdirSync(gDir, { recursive: true })
writeFileSync(join(ws.tmp, 'gemini', 'gproj', '.project_root'), 'C:\\demo\\gemini-proj')
writeFileSync(join(gDir, 'session-2026-10-19T10-00-aa.jsonl'),
  line({ sessionId: 'g-1', projectHash: 'h', startTime: ago(30) }) +
  line({ $set: { messages: [{ id: 'g-m1', timestamp: ago(30), type: 'user', content: '解釋這段程式' }, { id: 'g-m2', timestamp: ago(20), type: 'user', content: '再問一個問題' }] } }))

const app = launchApp(ws.configPath, { debugPort: 9355 })
let page
const body = () => page.evaluate('document.body.innerText')
const shot = async (name) => { if (shots) await page.screenshot(join(shots, name)) }
try {
  await waitFor(() => app.log.includes('[scan] 基準線'), 90_000, '第一次掃描完成')
  page = await connectPage(9355)
  // Electron 的 localStorage 會跨次執行保留（上次測試留下的 Agent 篩選會干擾），先還原成預設
  await page.evaluate(`localStorage.removeItem('agent-monitor:agent-filter'); location.reload()`)
  await sleep(1500)

  // ---- 匯入：每個來源各自進入資料庫，帶有來源、帳號與電腦
  await page.evaluate('window.api.startImport()')
  await waitFor(async () => Number((await ws.q('SELECT count(*) FROM message'))[0].count) >= 7, 30_000, '匯入完成')
  const bySource = Object.fromEntries((await ws.q('SELECT source, count(*)::int AS n FROM message GROUP BY 1')).map((x) => [x.source, x.n]))
  r.check('三個來源都匯入且標示來源（Claude 3、Codex 2、Gemini 2）', bySource['claude-code'] === 3 && bySource.codex === 2 && bySource.gemini === 2, JSON.stringify(bySource))
  const ident = await ws.q(`SELECT count(*)::int AS n FROM session WHERE os_user IS NOT NULL AND hostname IS NOT NULL`)
  r.check('每個 session 都帶有使用者帳號與電腦名稱', ident[0].n === 3)
  const info = await page.evaluate('window.api.getUserInfo()')
  r.check('getUserInfo 回傳電腦名稱、帳號、版本', info.ok && !!info.data.hostname && !!info.data.osUser && /^\d+\.\d+\.\d+/.test(info.data.version), JSON.stringify(info.data))
  r.check('session 的帳號與電腦等於目前環境', (await ws.q(`SELECT count(*)::int AS n FROM session WHERE os_user = $1 AND hostname = $2`, [info.data.osUser, info.data.hostname]))[0].n === 3)
  await ws.q(`INSERT INTO model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from) VALUES ('model-a', 3, 15, 3.75, 0.3, '1970-01-01') ON CONFLICT DO NOTHING`)

  // ---- 另一個使用者的資料不會出現在畫面
  await ws.q(`INSERT INTO project (folder_key, display_path, os_user, hostname, source) VALUES ('other-p', 'C:\\other', 'bob', 'PC-B', 'claude-code')`)
  await ws.q(`INSERT INTO session (session_id, project_id, first_ts, last_ts, os_user, hostname, source) SELECT 's-bob', id, now(), now(), 'bob', 'PC-B', 'claude-code' FROM project WHERE folder_key = 'other-p'`)
  await ws.q(`INSERT INTO message (session_id, external_id, role, ts, model, source) VALUES ('s-bob', 'bob-1', 'assistant', now(), 'model-a', 'claude-code')`)
  await ws.q(`INSERT INTO usage (message_id, input_tokens, output_tokens) SELECT id, 9000000, 0 FROM message WHERE external_id = 'bob-1'`)

  // ---- 今日總覽：全部
  await page.goto('#/today')
  await page.click('[data-testid=refresh]')
  await waitFor(() => page.exists('[data-testid=split-card]'), 20_000, '今日總覽拆分卡')
  let t = await body()
  r.check('全部：顯示各 Agent 用量與三個來源', t.includes('各 Agent 用量') && t.includes('Claude') && t.includes('Codex') && t.includes('Gemini'))
  r.check('他人（bob）的 9,000,000 token 不出現在畫面；合計只含自己的 2,410,000', !t.includes('9,000,000') && !t.includes('11,410,000') && t.includes('2,410,000 token'), '期望合計 2,410,000（Claude 1,550,000 + Codex 860,000）')
  r.check('Gemini 標示無 token 資料；合併費用註明不完整', t.includes('無 token 資料') && t.includes('不完整'))
  r.check('全域切換器六個選項', (await page.evaluate(`[...document.querySelectorAll('[data-testid=agent-switcher] [role=tab]')].map(e => e.innerText.trim()).join('|')`)) === '全部|Claude|Codex|Gemini|Antigravity|Copilot')
  await shot('1-today-all.png')

  // ---- 切換 Agent，並記住選擇
  await page.click('[data-testid=agent-codex]'); await sleep(900)
  t = await body()
  r.check('Codex：工具呼叫卡，無拆分表', t.includes('工具呼叫') && t.includes('shell_command') && !t.includes('各 Agent 用量'))
  r.check('Codex：費用依 gpt-5.5 預設單價計算（$4.45 = 0.5M×$5 + 0.3M×$0.5 + 0.06M×$30）', t.includes('$4.45'), t.match(/\$[\d.]+/g)?.join(' '))
  await shot('2-today-codex.png')
  await page.click('[data-testid=agent-gemini]'); await sleep(900)
  t = await body()
  r.check('Gemini：token 與費用為 —，說明只有次數與時間', t.includes('這個 Agent 沒有 token 資料') && t.includes('使用概況'))
  r.check('Gemini：不顯示「沒有使用紀錄」', !t.includes('還沒有使用紀錄'))
  r.check('切換器的選擇存入 localStorage', (await page.evaluate(`localStorage.getItem('agent-monitor:agent-filter')`)) === 'gemini')
  await shot('3-today-gemini.png')
  await page.evaluate('location.reload()'); await sleep(1500)
  r.check('重新載入後仍記住 Gemini', (await page.evaluate(`document.querySelector('[data-testid=agent-gemini]').getAttribute('aria-selected')`)) === 'true')

  await page.goto('#/skills'); await sleep(900)
  r.check('Gemini：頁面標題為「提問與時段」', (await page.text('[data-testid=page-title]')) === '提問與時段')
  await page.click('[data-testid=agent-codex]'); await sleep(900)
  r.check('Codex：頁面標題為「工具與時段」', (await page.text('[data-testid=page-title]')) === '工具與時段')
  await page.click('[data-testid=agent-claude-code]'); await sleep(900)
  r.check('Claude：頁面標題為「SKILL 與時段」並列出 SKILL', (await page.text('[data-testid=page-title]')) === 'SKILL 與時段' && (await body()).includes('demo'))

  await page.click('[data-testid=agent-all]'); await page.goto('#/projects'); await sleep(900)
  t = await body()
  r.check('專案統計：列出各來源專案並標示 Agent', t.includes('alpha') && t.includes('codex-proj') && t.includes('gemini-proj'))
  await shot('4-projects-all.png')
  await page.goto('#/history'); await sleep(900)
  r.check('提問歷史：不含他人的訊息；標示來源', !(await body()).includes('bob') && (await page.evaluate(`document.querySelectorAll('[data-testid=hit] [data-testid=source-tag]').length`)) > 0)

  // ---- 使用者選單
  await page.goto('#/today'); await sleep(500)
  await page.click('[data-testid=user-button]'); await sleep(300)
  await page.click('[data-testid=user-profile]'); await sleep(600)
  const prof = (await page.text('[data-testid=profile-info]')) ?? ''
  r.check('基本資料顯示電腦名稱、使用者帳號、版本', prof.includes(info.data.hostname) && prof.includes(info.data.osUser) && prof.includes('v' + info.data.version), prof.replace(/\n/g, ' '))
  await shot('5-profile.png')
  await page.click('[data-testid=profile-close]')

  // ---- 資料庫連線設定（FR-12）
  await page.openSettings(); await sleep(900)
  r.check('設定頁顯示資料庫連線卡與本機資料庫', (await page.exists('[data-testid=connection-card]')) && (await page.text('[data-testid=conn-mode]')) === '本機資料庫')
  const dbCfg = JSON.parse(readFileSync(ws.configPath, 'utf-8')).database
  const base = { host: dbCfg.host, port: dbCfg.port, database: dbCfg.database, user: dbCfg.user }
  const tested = await page.evaluate(`window.api.testConnection(${JSON.stringify({ ...base, password: dbCfg.password })})`)
  r.check('測試連線成功且版本一致', tested.ok && tested.data.ok && tested.data.schema === 'ok', JSON.stringify(tested.data))
  const badPw = await page.evaluate(`window.api.testConnection(${JSON.stringify({ ...base, password: 'wrong-password-xyz' })})`)
  r.check('測試連線：密碼錯誤回報失敗且訊息不含密碼', badPw.ok && !badPw.data.ok && !JSON.stringify(badPw).includes('wrong-password-xyz'), badPw.data?.message)
  const bad = await page.evaluate(`window.api.saveConnection(${JSON.stringify({ ...base, port: 99999 })})`)
  r.check('儲存不合法的連接埠被拒絕', !bad.ok && bad.error.code === 'VALIDATION')

  const saved = await page.evaluate(`window.api.saveConnection(${JSON.stringify({ ...base, host: 'localhost' })})`) // 不帶密碼＝沿用
  r.check('儲存（host=localhost，密碼留白）成功，仍是本機模式', saved.ok && saved.data.mode === 'local' && saved.data.hasPassword === true && !JSON.stringify(saved).includes(dbCfg.password), JSON.stringify(saved.data))
  const after = JSON.parse(readFileSync(ws.configPath, 'utf-8'))
  r.check('設定檔已更新並保留密碼、管理帳號與掃描設定', after.database.host === 'localhost' && after.database.password === dbCfg.password && !!after.database.adminPassword && after.scan.codexDir === join(ws.tmp, 'codex'))
  await waitFor(async () => (await page.evaluate('window.api.getDbState()')).status === 'ready', 30_000, '儲存後重新連線就緒')
  r.check('儲存後資料庫重新連線並就緒', true)

  // 切到「共用庫」（無法連線的主機）：模式變為共用、狀態 unavailable，並記下原本的本機連線；切回後清除
  const toShared = await page.evaluate(`window.api.saveConnection(${JSON.stringify({ ...base, host: 'db.invalid.example', migrate: 'never' })})`)
  r.check('切到共用庫主機：模式為共用、遮罩啟用、migration 為 never', toShared.ok && toShared.data.mode === 'shared' && toShared.data.maskingActive && toShared.data.migrate === 'never', JSON.stringify(toShared.data))
  r.check('記下原本的本機連線（供歷史遷移）', toShared.ok && toShared.data.previousLocal?.host === 'localhost')
  await waitFor(async () => (await page.evaluate('window.api.getDbState()')).status === 'unavailable', 60_000, '共用庫連不上時顯示無法連線')
  await page.goto('#/today'); await page.openSettings(); await sleep(900) // 離開再進入，重新載入連線狀態
  r.check('資料庫連不上時，連線設定仍可使用，並顯示共用資料庫與遷移卡片', (await page.exists('[data-testid=connection-card]')) && (await page.text('[data-testid=conn-mode]')) === '共用資料庫' && (await page.exists('[data-testid=transfer-card]')))
  await shot('6-settings-shared-down.png')
  r.check('共用庫不可用時主畫面橫幅提示會自動補收', ((await page.evaluate(`document.querySelector('[data-testid=db-banner]')?.innerText ?? ''`)) + '').includes('補收'))
  const back = await page.evaluate(`window.api.saveConnection(${JSON.stringify({ ...base, host: '127.0.0.1' })})`)
  r.check('切回本機庫：模式為本機，並清除遷移來源', back.ok && back.data.mode === 'local' && back.data.previousLocal === null)
  await waitFor(async () => (await page.evaluate('window.api.getDbState()')).status === 'ready', 30_000, '切回本機後就緒')
  r.check('切回本機後資料仍在且只看到自己的資料（2,410,000，不含 bob 的 9,000,000）', (await page.evaluate(`window.api.getTokenStats('all')`)).data.totals.total === 2_410_000)
} catch (e) {
  r.check('流程未中斷', false, e.message)
  try { console.log('--- 畫面文字 ---\n' + (await body()).slice(0, 1200)) } catch {}
  console.log(app.log.slice(-1500))
} finally {
  page?.close()
  app.child.kill()
  await sleep(1000)
  await ws.cleanup()
}
process.exit(r.allOk() ? 0 : 1)
