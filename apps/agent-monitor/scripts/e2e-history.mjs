// 端到端（真實畫面操作）：提問歷史與 Session 產出。
// 以假資料匯入後，在真正的 Electron 畫面上搜尋、檢視完整對話、換頁、查看推算的檔案變更。
// 前置：pnpm build、pnpm db:up。執行：node scripts/e2e-history.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answer, connectPage, createWorkspace, launchApp, prompt, reporter, sleep, waitFor } from './lib/harness.mjs'

const ws = createWorkspace()
const shots = process.env.SHOT_DIR
if (shots) mkdirSync(shots, { recursive: true })
const r = reporter()

const t0 = Date.parse('2026-03-02T01:00:00.000Z')
const at = (min) => new Date(t0 + min * 60_000).toISOString()
const tool = (id, name, file) => ({ type: 'tool_use', id, name, input: { file_path: file, content: '不應被保存', old_string: 'a', new_string: 'b' } })

mkdirSync(join(ws.projects, 'proj-alpha'), { recursive: true })
// session s-1：有提問、被拆成多行的回應、檔案變更
const s1 =
  line0('ai-title', 's-1', { aiTitle: '整理本週用量報表' }) +
  prompt('s-1', '請幫我統計本週的 token 用量，並整理成報表', at(0), { cwd: 'C:\\demo\\alpha' }) +
  answer('s-1', 'm1', '好的，我先統計用量。', at(1), { cwd: 'C:\\demo\\alpha', attributionSkill: 'demo' }, [10, 20, 0, 0], 'model-a', [tool('t1', 'Write', 'C:\\demo\\alpha\\report.md')]) +
  answer('s-1', 'm1', '統計完成：本週共使用 123 萬 token。', at(2), { cwd: 'C:\\demo\\alpha', attributionSkill: 'demo' }, [10, 20, 0, 0], 'model-a', [tool('t2', 'Edit', 'C:\\demo\\alpha\\report.md'), tool('t3', 'Edit', 'C:\\demo\\alpha\\src\\app.ts')]) +
  prompt('s-1', '百分比符號 100% 與底線 a_b 要能被正確搜尋', at(5), { cwd: 'C:\\demo\\alpha' }) +
  answer('s-1', 'm2', '收到，100% 與 a_b 都是一般文字。', at(6), { cwd: 'C:\\demo\\alpha' }, [1, 1, 0, 0], 'model-a')
// session s-2：沒有任何檔案變更
const s2 =
  prompt('s-2', '這是另一個 session 的提問，內容是閒聊', at(60), { cwd: 'C:\\demo\\alpha' }) +
  answer('s-2', 'm3', '好的，閒聊愉快。', at(61), { cwd: 'C:\\demo\\alpha' }, [1, 1, 0, 0], 'model-a', [{ type: 'tool_use', id: 't9', name: 'Bash', input: { command: 'echo hi' } }])
// 大量提問，用來測試分頁
let many = ''
for (let i = 0; i < 25; i++) many += prompt('s-3', `分頁測試提問第 ${i + 1} 則`, at(120 + i), { cwd: 'C:\\demo\\alpha' })
writeFileSync(join(ws.projects, 'proj-alpha', 's-1.jsonl'), s1)
writeFileSync(join(ws.projects, 'proj-alpha', 's-2.jsonl'), s2)
writeFileSync(join(ws.projects, 'proj-alpha', 's-3.jsonl'), many)

function line0(type, session, fields) {
  return JSON.stringify({ type, sessionId: session, ...fields }) + '\n'
}

const app = launchApp(ws.configPath, { debugPort: 9343 })
let page
const body = () => page.evaluate('document.body.innerText')
const count = (sel) => page.evaluate(`document.querySelectorAll(${JSON.stringify(sel)}).length`)
try {
  await waitFor(() => app.log.includes('[scan] 基準線'), 90_000, '第一次掃描完成')
  page = await connectPage(9343)

  // ---- 空狀態 ----
  await page.goto('#/history')
  await waitFor(() => page.exists('[data-testid=empty-hint]'), 20_000, '提問歷史空狀態')
  r.check('提問歷史：尚無資料時提示手動匯入', (await page.text('[data-testid=empty-hint]')).includes('設定'))
  await page.goto('#/outputs')
  await waitFor(() => page.exists('[data-testid=empty-hint]'), 20_000, 'Session 產出空狀態')
  r.check('Session 產出：尚無資料時提示手動匯入', (await page.text('[data-testid=empty-hint]')).includes('設定'))

  await page.evaluate('window.api.startImport()')
  await waitFor(async () => Number((await ws.q('SELECT count(*) FROM message'))[0].count) >= 31, 30_000, '匯入完成')

  // ---- 提問歷史：搜尋 ----
  await page.goto('#/history')
  await waitFor(async () => (await count('[data-testid=hit]')) > 0, 20_000, '最近訊息列出')
  r.check('提問歷史：預設列出最近的訊息（分頁，每頁 20 則）', (await count('[data-testid=hit]')) === 20)
  r.check('提問歷史：顯示總則數與頁數', /共 \d+ 則/.test(await page.text('[data-testid=result-count]')) && (await body()).includes('第 1 / 2 頁'))

  await page.setValue('[data-testid=search-input]', '統計')
  await page.click('[data-testid=search-button]')
  await waitFor(async () => (await page.text('[data-testid=result-count]'))?.includes('「統計」'), 10_000, '搜尋結果')
  const countText = await page.text('[data-testid=result-count]')
  r.check('搜尋「統計」：提問與 AI 回應全文都能命中（2 則）', /共 2 則符合/.test(countText), countText)
  r.check('搜尋結果標出關鍵字、顯示專案與 session 標題', (await page.exists('[data-testid=hit] mark')) && (await body()).includes('alpha') && (await body()).includes('整理本週用量報表'))
  if (shots) await page.screenshot(join(shots, 'history-search.png'))

  // 特殊字元當成字面
  await page.setValue('[data-testid=search-input]', '100%')
  await page.click('[data-testid=search-button]')
  await waitFor(async () => (await page.text('[data-testid=result-count]'))?.includes('「100%」'), 10_000, '百分比搜尋')
  r.check('搜尋 100%：% 當成一般字元（2 則）', /共 2 則符合/.test(await page.text('[data-testid=result-count]')), await page.text('[data-testid=result-count]'))
  await page.setValue('[data-testid=search-input]', 'a_b')
  await page.click('[data-testid=search-button]')
  await sleep(1200)
  r.check('搜尋 a_b：底線當成一般字元（2 則）', /共 2 則符合/.test(await page.text('[data-testid=result-count]')), await page.text('[data-testid=result-count]'))
  await page.setValue('[data-testid=search-input]', '完全不存在的詞彙')
  await page.click('[data-testid=search-button]')
  await sleep(1200)
  r.check('沒有符合時顯示說明', (await page.text('[data-testid=empty-hint]'))?.includes('沒有符合的內容'))

  // ---- 完整對話 ----
  await page.setValue('[data-testid=search-input]', '統計完成')
  await page.click('[data-testid=search-button]')
  await waitFor(async () => (await count('[data-testid=hit]')) === 1, 10_000, '單筆結果')
  await page.click('[data-testid=hit]')
  await waitFor(async () => (await count('[data-testid=detail-msg]')) > 0, 10_000, '完整對話載入')
  const detail = await page.text('[data-testid=detail]')
  r.check('點選結果可檢視 session 的完整對話（提問與回應全文）', (await count('[data-testid=detail-msg]')) === 4 && detail.includes('請幫我統計本週的 token 用量') && detail.includes('統計完成：本週共使用 123 萬 token'))
  r.check('被拆成多行的回應合併為完整全文並依序呈現', detail.indexOf('好的，我先統計用量。') >= 0 && detail.indexOf('好的，我先統計用量。') < detail.indexOf('統計完成'))
  r.check('工具輸入內容（不應被保存）沒有出現在資料庫', Number((await ws.q(`SELECT count(*) FROM message_part WHERE content LIKE '%不應被保存%'`))[0].count) === 0)
  if (shots) await page.screenshot(join(shots, 'history-detail.png'))

  // ---- 分頁 ----
  await page.click('[data-testid=search-clear]')
  await waitFor(async () => (await count('[data-testid=hit]')) === 20, 10_000, '清除後回到最近訊息')
  await page.click('[data-testid=next]')
  await waitFor(async () => (await page.evaluate(`document.body.innerText`)).includes('第 2 / 2 頁'), 10_000, '第二頁')
  r.check('分頁：第二頁顯示剩餘訊息（31 - 20 = 11 則）', (await count('[data-testid=hit]')) === 11, `hits=${await count('[data-testid=hit]')}`)

  // ---- Session 產出 ----
  await page.goto('#/outputs')
  await waitFor(async () => (await count('[data-testid=session-list] li')) >= 3, 20_000, 'session 清單')
  r.check('Session 產出：列出所有 session', (await count('[data-testid=session-list] li')) === 3)
  await page.click('[data-testid=session-s-1]')
  await waitFor(() => page.exists('[data-testid=file-table]'), 10_000, '檔案變更清單')
  const files = await page.text('[data-testid=file-table]')
  r.check('顯示由 Edit / Write 推算的檔案變更（2 個檔案）', (await count('[data-testid=file-table] tbody tr')) === 2 && files.includes('report.md') && files.includes('app.ts'))
  r.check('report.md 被 Write 與 Edit 各變更過（共 2 次）', /report\.md[\s\S]*Edit、Write[\s\S]*2/.test(files) || /Edit、Write\s+2/.test(files), files.replace(/\s+/g, ' ').slice(0, 100))
  r.check('清楚說明為推算且不含 Bash 產生的檔案', (await page.text('[data-testid=estimate-note]')).includes('不含'))
  if (shots) await page.screenshot(join(shots, 'outputs.png'))
  await page.click('[data-testid=session-s-2]')
  await waitFor(() => page.exists('[data-testid=no-files]'), 10_000, '無檔案變更')
  r.check('沒有變更檔案的 session 顯示說明（Bash 不計）', (await page.text('[data-testid=no-files]')).includes('沒有透過 Edit 或 Write'))

  // 從網址直接開啟（今日總覽的連結行為）
  await page.goto('#/outputs?session=s-1')
  await waitFor(() => page.exists('[data-testid=file-table]'), 10_000, '以網址開啟指定 session')
  r.check('可由網址參數直接開啟指定 session', true)
} catch (e) {
  r.check(String(e.message), false, '\n--- 應用程式輸出 ---\n' + app.log.slice(-1500))
} finally {
  page?.close()
  app.child.kill()
  await sleep(1500)
  await ws.cleanup()
}
process.exit(r.allOk() ? 0 : 1)
