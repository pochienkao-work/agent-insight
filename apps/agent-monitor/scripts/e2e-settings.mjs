// 端到端（真實畫面操作）：設定畫面。
// 流程：啟動應用程式 → 確認首次啟動不自動匯入 → 在畫面上手動匯入 → 重複匯入 → 修改掃描間隔 → 設定單價（含改價）。
// 前置：pnpm build、pnpm db:up。執行：node scripts/e2e-settings.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answer, connectPage, createWorkspace, launchApp, prompt, reporter, sleep, waitFor } from './lib/harness.mjs'

const ws = createWorkspace()
const shots = process.env.SHOT_DIR
if (shots) mkdirSync(shots, { recursive: true })
const r = reporter()

// 兩個 session、三個專案資料夾中的假歷史資料
mkdirSync(join(ws.projects, 'proj-alpha'), { recursive: true })
mkdirSync(join(ws.projects, 'proj-beta'), { recursive: true })
writeFileSync(
  join(ws.projects, 'proj-alpha', 's-1.jsonl'),
  prompt('s-1', '請整理本週的工作紀錄', '2026-03-02T01:00:00.000Z') +
    answer('s-1', 'm-1', '好的，以下是本週的整理。', '2026-03-02T01:00:05.000Z', { attributionSkill: 'demo' }, [1_000_000, 100_000, 0, 0], 'model-a') +
    answer('s-1', 'm-2', '補充說明。', '2026-03-02T02:00:05.000Z', {}, [500_000, 50_000, 0, 0], 'model-b')
)
writeFileSync(
  join(ws.projects, 'proj-beta', 's-2.jsonl'),
  prompt('s-2', '第二個專案的提問', '2026-03-03T01:00:00.000Z') + answer('s-2', 'm-3', '第二個專案的回答', '2026-03-03T01:00:05.000Z')
)
const EXPECTED_MESSAGES = 5 // 2 則提問 + 3 則 assistant 訊息

const app = launchApp(ws.configPath, { debugPort: 9341 })
let page
try {
  await waitFor(() => app.log.includes('[scan] 基準線'), 90_000, '第一次掃描完成')
  const before = Number((await ws.q('SELECT count(*) FROM message'))[0].count)
  r.check('首次啟動不自動匯入歷史資料', before === 0, `messages=${before}`)

  page = await connectPage(9341)
  await page.openSettings()
  await waitFor(() => page.exists('[data-testid=interval-input]'), 20_000, '設定畫面載入')
  r.check('設定畫面顯示掃描間隔與讀取位置', (await page.text('.settings')).includes(ws.projects))
  if (shots) await page.screenshot(join(shots, 'settings-initial.png'))

  // ---- 手動匯入（需要先確認）----
  await page.click('[data-testid=import-start]')
  r.check('匯入前要求確認', await page.exists('[data-testid=import-confirm]'))
  r.check('尚未確認前不會匯入', Number((await ws.q('SELECT count(*) FROM message'))[0].count) === 0)
  await page.click('[data-testid=import-confirm-yes]')
  await waitFor(() => page.exists('[data-testid=import-result]'), 60_000, '匯入結果顯示')
  const resultText = await page.text('[data-testid=import-result]')
  const after = Number((await ws.q('SELECT count(*) FROM message'))[0].count)
  r.check('手動匯入後歷史資料進入資料庫', after === EXPECTED_MESSAGES, `messages=${after}`)
  r.check('畫面顯示成功與失敗筆數', /新增 5 則訊息/.test(resultText) && /失敗 0 個/.test(resultText), resultText.replace(/\s+/g, ' ').slice(0, 90))
  if (shots) await page.screenshot(join(shots, 'settings-imported.png'))

  // ---- 重複匯入不產生重複資料 ----
  await page.click('[data-testid=import-start]')
  await page.click('[data-testid=import-confirm-yes]')
  await sleep(2500)
  const again = Number((await ws.q('SELECT count(*) FROM message'))[0].count)
  const parts = Number((await ws.q('SELECT count(*) FROM message_part'))[0].count)
  const usage = Number((await ws.q('SELECT count(*) FROM usage'))[0].count)
  r.check('重複匯入不產生重複資料', again === EXPECTED_MESSAGES && parts === EXPECTED_MESSAGES && usage === 3, `messages=${again} parts=${parts} usage=${usage}`)

  // ---- 掃描間隔 ----
  await page.setValue('[data-testid=interval-input]', 25)
  await page.click('[data-testid=interval-save]')
  await waitFor(async () => (await page.text('[data-testid=interval-msg]'))?.includes('25'), 10_000, '間隔儲存訊息')
  const saved = await ws.q(`SELECT value FROM app_setting WHERE key = 'scan.intervalMinutes'`)
  r.check('修改掃描間隔並保存', saved[0]?.value === 25)
  await page.setValue('[data-testid=interval-input]', 0)
  await page.click('[data-testid=interval-save]')
  await waitFor(async () => (await page.text('[data-testid=interval-msg]'))?.includes('1'), 10_000, '間隔驗證訊息')
  r.check('不合法的間隔被拒絕且不影響原值', (await ws.q(`SELECT value FROM app_setting WHERE key = 'scan.intervalMinutes'`))[0].value === 25)

  // ---- 單價（匯入後 model-a、model-b 已出現在清單）----
  await page.openSettings()
  await waitFor(() => page.exists('[data-testid=price-row-model-a]'), 20_000, '模型清單')
  r.check('有用量但未設定單價的模型會被警示', (await page.text('[data-testid=unpriced-warning]'))?.includes('model-a'))
  const priceRow = (m, i, v) => page.setValue(`[data-testid=price-row-${m}] td:nth-child(${i}) input`, v)
  for (const [i, v] of [[2, 3], [3, 15], [4, 3.75], [5, 0.3]]) await priceRow('model-a', i, v)
  await page.click('[data-testid=price-save-model-a]')
  await waitFor(async () => (await page.text('[data-testid=price-msg]'))?.includes('model-a'), 10_000, '單價儲存訊息')
  let versions = await ws.q(`SELECT input_per_mtok, effective_from FROM model_price WHERE model = 'model-a' ORDER BY effective_from`)
  r.check('第一筆單價從最早時間生效', versions.length === 1 && new Date(versions[0].effective_from).getUTCFullYear() === 1970)

  await sleep(1100)
  await page.openSettings()
  await waitFor(() => page.exists('[data-testid=price-row-model-a]'), 20_000, '模型清單')
  await priceRow('model-a', 2, 6)
  await page.click('[data-testid=price-save-model-a]')
  await sleep(1500)
  versions = await ws.q(`SELECT input_per_mtok FROM model_price WHERE model = 'model-a' ORDER BY effective_from`)
  r.check('改價新增版本且保留舊版本', versions.length === 2 && Number(versions[0].input_per_mtok) === 3 && Number(versions[1].input_per_mtok) === 6, JSON.stringify(versions.map((v) => Number(v.input_per_mtok))))

  await page.setValue('[data-testid=price-row-model-a] td:nth-child(2) input', 'abc')
  await page.click('[data-testid=price-save-model-a]')
  await sleep(1000)
  r.check('不合法的單價被拒絕', (await ws.q(`SELECT count(*) FROM model_price WHERE model = 'model-a'`))[0].count === '2')
  if (shots) await page.screenshot(join(shots, 'settings-prices.png'))
} catch (e) {
  r.check(String(e.message), false, '\n--- 應用程式輸出 ---\n' + app.log.slice(-1500))
} finally {
  page?.close()
  app.child.kill()
  await sleep(1500)
  await ws.cleanup()
}
process.exit(r.allOk() ? 0 : 1)
