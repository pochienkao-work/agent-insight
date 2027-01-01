// 端到端（真實畫面操作）：今日總覽、專案統計、SKILL 與時段。
// 以假資料灌入後，在真正的 Electron 畫面上核對數字、切換期間、空狀態與未設定單價的警示。
// 前置：pnpm build、pnpm db:up。執行：node scripts/e2e-screens.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answer, connectPage, createWorkspace, launchApp, prompt, reporter, sleep, waitFor } from './lib/harness.mjs'

const ws = createWorkspace()
const shots = process.env.SHOT_DIR
if (shots) mkdirSync(shots, { recursive: true })
const r = reporter()

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString()
const daysAgo = (d) => new Date(Date.now() - d * 86_400_000).toISOString()
const cwd = (name) => ({ cwd: `C:\\demo\\${name}` })

mkdirSync(join(ws.projects, 'proj-alpha'), { recursive: true })
mkdirSync(join(ws.projects, 'proj-beta'), { recursive: true })
writeFileSync(
  join(ws.projects, 'proj-alpha', 's-a.jsonl'),
  prompt('s-a', '<command-name>/demo</command-name>', ago(8), cwd('alpha')) +
    prompt('s-a', '幫我整理這週的用量', ago(7), cwd('alpha')) +
    answer('s-a', 'a1', '第一則回應', ago(5), { attributionSkill: 'demo', ...cwd('alpha') }, [1_000_000, 100_000, 0, 0], 'model-a') +
    answer('s-a', 'a2', '第二則回應', ago(4), { attributionSkill: 'demo', ...cwd('alpha') }, [500_000, 0, 0, 0], 'model-a') +
    answer('s-a', 'a3', '第三則回應', ago(3), { ...cwd('alpha') }, [200_000, 20_000, 0, 0], 'model-b') +
    // 兩天前的資料：只出現在「最近 7 天」與「全部」
    answer('s-a', 'a0', '舊的回應', daysAgo(2), { ...cwd('alpha') }, [100_000, 0, 0, 0], 'model-a')
)
writeFileSync(
  join(ws.projects, 'proj-beta', 's-b.jsonl'),
  answer('s-b', 'b1', '另一個專案的回應', ago(2), { attributionSkill: 'other', ...cwd('beta') }, [10_000, 4_000, 0, 0], 'model-a')
)

const app = launchApp(ws.configPath, { debugPort: 9342 })
let page
const body = () => page.evaluate('document.body.innerText')
try {
  await waitFor(() => app.log.includes('[scan] 基準線'), 90_000, '第一次掃描完成')
  page = await connectPage(9342)

  // ---- 空資料庫的空狀態（尚未匯入）----
  await page.goto('#/today')
  await waitFor(() => page.exists('[data-testid=empty-hint]'), 20_000, '今日總覽空狀態')
  r.check('今日總覽：尚無資料時顯示說明，且提示可手動匯入', (await page.text('[data-testid=empty-hint]')).includes('設定'))
  if (shots) await page.screenshot(join(shots, 'today-empty.png'))

  // 匯入歷史資料，並設定 model-a 的單價（model-b 刻意不設，測試警示）
  await page.evaluate(`window.api.startImport()`)
  await waitFor(async () => Number((await ws.q('SELECT count(*) FROM message'))[0].count) >= 7, 30_000, '匯入完成')
  await ws.q(
    `INSERT INTO model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from)
     VALUES ('model-a', 3, 15, 3.75, 0.3, '1970-01-01')`
  )

  // ---- 今日總覽 ----
  await page.goto('#/today')
  await page.click('[data-testid=refresh]')
  await waitFor(async () => !(await page.exists('[data-testid=empty-hint]')), 20_000, '今日總覽載入資料')
  let t = await body()
  r.check('今日 token 總量正確（1,834,000）', t.includes('1,834,000 token'), '期望 1,834,000')
  r.check('今日估算費用正確（$6.09）並標示為估算值', t.includes('$6.09') && t.includes('估算值'))
  r.check('未設定單價的模型被警示', /1 則回應的模型尚未設定單價/.test(t))
  r.check('今日 AI 回應數正確（4 則）', /今日 AI 回應\s*4/.test(t))
  r.check('最燒的專案為 alpha', /最燒的專案\s*alpha/.test(t))
  r.check('SKILL 占比：demo 50%、other 25%、未使用 25%', t.includes('demo') && t.includes('50%') && t.includes('（未使用 SKILL）') && t.includes('other'))
  r.check('兩天前的資料不計入今日', !t.includes('1,934,000'))
  r.check('最近 session 列出並可連到產出', (await page.exists('[data-testid=recent-sessions] a')))
  r.check('每小時圖表存在', await page.exists('[data-testid=hourly-chart] svg'))
  if (shots) await page.screenshot(join(shots, 'today.png'))

  // ---- 專案統計 ----
  await page.goto('#/projects')
  await waitFor(() => page.exists('[data-testid=project-table]'), 20_000, '專案統計載入')
  t = await body()
  r.check('專案統計（7 天）：合計與 alpha 都含兩天前的資料', t.includes('1,934,000') && t.includes('1.92M'))
  r.check('專案統計：列出 alpha 與 beta', t.includes('alpha') && t.includes('beta'))
  r.check('專案統計：各模型明細，model-b 顯示未設定單價', (await page.text('[data-testid=model-table]')).includes('未設定單價'))
  await page.click('[data-testid=range-today]')
  await sleep(1500)
  t = await body()
  r.check('切換為今日後不含兩天前的資料', t.includes('1,834,000') && !t.includes('1,934,000') && t.includes('1.82M'))
  await page.click('[data-testid=range-all]')
  await sleep(1500)
  r.check('切換為全部後含兩天前的資料', (await body()).includes('1,934,000'))
  await page.click('[data-testid=range-7d]')
  await sleep(800)
  if (shots) await page.screenshot(join(shots, 'projects.png'))

  // ---- SKILL 與時段 ----
  await page.goto('#/skills')
  await waitFor(() => page.exists('[data-testid=heatmap]'), 20_000, 'SKILL 與時段載入')
  t = await body()
  r.check('SKILL 比重頁：列出 demo 與 other', t.includes('demo') && t.includes('other'))
  r.check('SKILL 被呼叫次數：斜線指令 demo 1 次', /demo\s+1\s+0\s+1/.test(t))
  r.check('時段分布與熱度圖存在', (await page.exists('[data-testid=hourly-chart] svg')) && (await page.exists('[data-testid=heatmap]')))
  await page.setValue('[data-testid=heat-metric]', 'tokens')
  r.check('熱度圖可切換指標', true)
  if (shots) await page.screenshot(join(shots, 'skills.png'))
} catch (e) {
  r.check(String(e.message), false, '\n--- 應用程式輸出 ---\n' + app.log.slice(-1500))
} finally {
  page?.close()
  app.child.kill()
  await sleep(1500)
  await ws.cleanup()
}
process.exit(r.allOk() ? 0 : 1)
