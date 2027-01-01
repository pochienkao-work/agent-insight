// 以「這台電腦上真實的 Claude Code 對話紀錄」驗證匯入的正確性與效能。
// 為保護隱私：先把 ~/.claude/projects 複製成暫存快照（避免對話進行中檔案變動影響比對），
// 匯入到隔離的暫存資料庫，只輸出統計數字，結束後暫存資料庫與快照全部刪除，不碰開發用資料庫。
// 比對方式：另以獨立的簡單程式直接從原始檔計算 token 總量與訊息數，和資料庫結果核對。
// 前置：pnpm build、pnpm db:up。執行：node scripts/e2e-real-data.mjs
import { cpSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { connectPage, createWorkspace, launchApp, reporter, sleep, waitFor } from './lib/harness.mjs'

const realDir = join(homedir(), '.claude', 'projects')
const r = reporter()
const ws = createWorkspace()
let app
let page
try {
  // 快照
  cpSync(realDir, ws.projects, { recursive: true })

  // ---- 獨立計算（不使用應用程式的程式碼）----
  const files = []
  const walk = (d) => { for (const e of readdirSync(d)) { const p = join(d, e); statSync(p).isDirectory() ? walk(p) : p.endsWith('.jsonl') && files.push(p) } }
  walk(ws.projects)
  const seen = new Set()
  const exp = { files: files.length, messages: 0, usageRows: 0, input: 0, output: 0, cacheCreation: 0, cacheRead: 0, skillMessages: 0 }
  for (const f of files) {
    for (const l of readFileSync(f, 'utf8').split('\n')) {
      if (!l.trim()) continue
      let o
      try { o = JSON.parse(l) } catch { continue }
      if (o.type !== 'assistant' || !o.message?.id || !o.sessionId || !o.timestamp || !o.uuid) continue
      const key = o.sessionId + '|' + o.message.id
      if (seen.has(key)) continue
      seen.add(key)
      exp.messages++
      if (o.attributionSkill) exp.skillMessages++
      const u = o.message.usage
      if (u && o.message.model !== '<synthetic>') {
        exp.usageRows++
        exp.input += u.input_tokens || 0
        exp.output += u.output_tokens || 0
        exp.cacheCreation += u.cache_creation_input_tokens || 0
        exp.cacheRead += u.cache_read_input_tokens || 0
      }
    }
  }

  app = launchApp(ws.configPath, { debugPort: 9348 })
  page = await connectPage(9348)
  await waitFor(() => app.log.includes('[scan] 基準線'), 120_000, '第一次掃描完成')
  r.check('第一次啟動不自動匯入真實歷史資料', Number((await ws.q('SELECT count(*) FROM message'))[0].count) === 0)

  // ---- 手動匯入 ----
  await page.evaluate(`window.__done = null; window.api.onScanFinished((x) => (window.__done = x)); window.api.startImport()`)
  await waitFor(() => page.evaluate('window.__done !== null'), 300_000, '匯入完成')
  const done = await page.evaluate('window.__done')
  const s = done.summary
  console.log(`匯入摘要：${s.filesTotal} 個檔案、新增 ${s.stats.messagesNew} 則訊息（提問 ${s.stats.promptsNew}）、略過損毀行 ${s.stats.invalidLines}、失敗檔案 ${s.filesFailed}、耗時 ${(s.durationMs / 1000).toFixed(1)} 秒`)
  r.check('匯入沒有失敗的檔案', s.filesFailed === 0 && !done.error, done.error ?? '')
  r.check('沒有損毀行', s.stats.invalidLines === 0)
  r.check('匯入耗時在可接受範圍（< 60 秒）', s.durationMs < 60_000, `${(s.durationMs / 1000).toFixed(1)} 秒`)

  // ---- 與獨立計算核對 ----
  const db = (await ws.q(`
    SELECT (SELECT count(*) FROM message WHERE role = 'assistant') AS messages,
           (SELECT count(*) FROM usage) AS usage_rows,
           (SELECT coalesce(sum(input_tokens),0) FROM usage) AS input,
           (SELECT coalesce(sum(output_tokens),0) FROM usage) AS output,
           (SELECT coalesce(sum(cache_creation_tokens),0) FROM usage) AS cc,
           (SELECT coalesce(sum(cache_read_tokens),0) FROM usage) AS cr,
           (SELECT count(*) FROM message WHERE role = 'assistant' AND skill IS NOT NULL) AS skill_messages,
           (SELECT count(*) FROM session) AS sessions, (SELECT count(*) FROM project) AS projects,
           (SELECT count(*) FROM message WHERE role = 'user') AS prompts,
           (SELECT count(*) FROM tool_call) AS tool_calls`))[0]
  const n = (v) => Number(v)
  console.log(`資料庫：assistant 訊息 ${db.messages}、usage ${db.usage_rows}、session ${db.sessions}、專案 ${db.projects}、提問 ${db.prompts}、工具呼叫 ${db.tool_calls}`)
  console.log(`token：輸入 ${n(db.input)}、輸出 ${n(db.output)}、快取寫入 ${n(db.cc)}、快取讀取 ${n(db.cr)}`)
  r.check('assistant 訊息數與獨立計算一致（去重後）', n(db.messages) === exp.messages, `資料庫 ${db.messages}／獨立計算 ${exp.messages}`)
  r.check('usage 筆數一致', n(db.usage_rows) === exp.usageRows, `${db.usage_rows}／${exp.usageRows}`)
  r.check('輸入 token 總量一致', n(db.input) === exp.input, `${n(db.input)}／${exp.input}`)
  r.check('輸出 token 總量一致', n(db.output) === exp.output, `${n(db.output)}／${exp.output}`)
  r.check('快取寫入 token 總量一致', n(db.cc) === exp.cacheCreation, `${n(db.cc)}／${exp.cacheCreation}`)
  r.check('快取讀取 token 總量一致', n(db.cr) === exp.cacheRead, `${n(db.cr)}／${exp.cacheRead}`)
  r.check('有 SKILL 歸屬的訊息數一致', n(db.skill_messages) === exp.skillMessages, `${db.skill_messages}／${exp.skillMessages}`)

  // ---- 重複匯入 ----
  const before = n((await ws.q('SELECT count(*) FROM message_part'))[0].count)
  await page.evaluate(`window.__done = null; window.api.startImport()`)
  await waitFor(() => page.evaluate('window.__done !== null'), 300_000, '第二次匯入完成')
  const again = (await page.evaluate('window.__done')).summary
  r.check('對真實資料重複匯入不產生重複', again.stats.messagesNew === 0 && n((await ws.q('SELECT count(*) FROM message_part'))[0].count) === before, `第二次新增 ${again.stats.messagesNew} 則；耗時 ${(again.durationMs / 1000).toFixed(1)} 秒`)

  // ---- 各畫面查詢真實資料 ----
  const t0 = Date.now()
  const ov = await page.evaluate('window.api.getOverview()')
  const pr = await page.evaluate('window.api.getProjectStats("all")')
  const sk = await page.evaluate('window.api.getSkillStats("all")')
  const hr = await page.evaluate('window.api.getHourlyStats("all")')
  const se = await page.evaluate('window.api.searchMessages({ q: "token", limit: 20 })')
  const ms = Date.now() - t0
  r.check('各統計查詢在真實資料上都成功', [ov, pr, sk, hr, se].every((x) => x.ok), `${ms} ms`)
  const shareSum = sk.data.rows.reduce((a, x) => a + x.share, 0)
  r.check('SKILL 占比加總為 100%', Math.abs(shareSum - 1) < 1e-9, String(shareSum))
  r.check('專案統計的 token 加總等於 usage 總量', pr.data.reduce((a, x) => a + x.total, 0) === n(db.input) + n(db.output) + n(db.cc) + n(db.cr))
  console.log(`查詢：總覽／專案／SKILL／時段／搜尋 共 ${ms} ms；搜尋「token」命中 ${se.data.total} 則`)
} catch (e) {
  r.check(String(e.message), false, '\n--- 應用程式輸出 ---\n' + (app?.log ?? '').slice(-800))
} finally {
  page?.close()
  app?.child.kill()
  await sleep(1500)
  await ws.cleanup()
}
process.exit(r.allOk() ? 0 : 1)
