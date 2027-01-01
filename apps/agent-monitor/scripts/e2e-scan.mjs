// 端到端驗證：啟動真正的 Electron 應用程式，檢查「定時掃描」的完整行為。
//   1. 第一次掃描只建立基準線，不匯入既有歷史（FR-11 前提）
//   2. 新增一則提問與回應後，在一個掃描週期內進入資料庫（FR-01）
// 使用隔離的暫存資料庫、暫存 transcript 目錄與假資料，不會碰到真實的 ~/.claude 與開發用資料庫。
// 前置：pnpm build、pnpm db:up。執行：node scripts/e2e-scan.mjs
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const suffix = randomBytes(4).toString('hex')
const DB = `cm_e2e_${suffix}`
const ROLE = `cm_e2e_app_${suffix}`
const ADMIN = { host: '127.0.0.1', port: 5433, user: 'cm_admin', password: 'dev-admin-change-me' }

const tmp = mkdtempSync(join(tmpdir(), 'cm-e2e-'))
const projects = join(tmp, 'projects')
mkdirSync(join(projects, 'proj-e2e'), { recursive: true })
const transcript = join(projects, 'proj-e2e', 'sess-e2e.jsonl')
const configPath = join(tmp, 'config.json')

const line = (o) => JSON.stringify(o) + '\n'
const prompt = (text, ts) =>
  line({ type: 'user', sessionId: 'sess-e2e', uuid: `u-${text}`, timestamp: ts, cwd: 'C:\\demo', isSidechain: false, message: { role: 'user', content: text } })
const answer = (id, text, ts) =>
  line({
    type: 'assistant', sessionId: 'sess-e2e', uuid: `a-${id}`, timestamp: ts, cwd: 'C:\\demo', isSidechain: false,
    message: { id, role: 'assistant', model: 'claude-test-1', content: [{ type: 'text', text }],
      usage: { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 } }
  })

writeFileSync(transcript, prompt('舊的提問', '2026-01-01T00:00:00.000Z') + answer('msg-old', '舊的回答', '2026-01-01T00:00:01.000Z'))
writeFileSync(
  configPath,
  JSON.stringify({
    database: { host: ADMIN.host, port: ADMIN.port, database: DB, user: ROLE, password: 'e2e-only-password', adminUser: ADMIN.user, adminPassword: ADMIN.password },
    scan: { intervalMinutes: 1, projectsDir: projects, codexDir: projects + '-codex', geminiDir: projects + '-gemini', antigravityDir: projects + '-antigravity', copilotDir: projects + '-copilot' }
  })
)

const env = { ...process.env, AGENT_MONITOR_CONFIG: configPath, AGENT_MONITOR_AUTO_QUIT_SEC: '170' }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe'), ['.'], { cwd: appDir, env })
let log = ''
child.stdout.on('data', (d) => (log += d))
child.stderr.on('data', (d) => (log += d))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, timeoutMs, label) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    try { const v = await fn(); if (v) return Date.now() - t0 } catch { /* 資料庫尚未建立 */ }
    await sleep(1000)
  }
  throw new Error(`逾時：${label}`)
}
async function q(sql) {
  const c = new pg.Client({ ...ADMIN, database: DB })
  await c.connect()
  try { return (await c.query(sql)).rows } finally { await c.end() }
}

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`) }

try {
  await waitFor(async () => log.includes('[scan] 基準線'), 90_000, '第一次掃描（基準線）')
  const count1 = Number((await q('SELECT count(*) FROM message'))[0].count)
  const base = await q(`SELECT value FROM app_setting WHERE key = 'scan.baselineDoneAt'`)
  check('第一次掃描只建立基準線，沒有匯入既有歷史', count1 === 0 && base.length === 1, `messages=${count1}`)

  appendFileSync(transcript, prompt('新的提問', new Date().toISOString()) + answer('msg-new', '新的回答', new Date().toISOString()))
  const waited = await waitFor(async () => Number((await q('SELECT count(*) FROM message'))[0].count) >= 2, 120_000, '新內容進入資料庫')
  check('新增內容在一個掃描週期內進入資料庫', waited <= 75_000, `${Math.round(waited / 1000)} 秒（間隔設定為 1 分鐘）`)

  const msgs = await q(`SELECT role, source, (SELECT content FROM message_part p WHERE p.message_id = m.id LIMIT 1) AS c FROM message m ORDER BY role`)
  check('只有新內容被匯入（舊歷史仍未匯入）', msgs.length === 2 && !msgs.some((m) => m.c.includes('舊')), JSON.stringify(msgs.map((m) => m.role)))
  check('usage 與 source 正確', Number((await q('SELECT count(*) FROM usage'))[0].count) === 1 && msgs.every((m) => m.source === 'claude-code'))
} catch (e) {
  check(String(e.message), false, '\n--- 應用程式輸出 ---\n' + log.slice(-1500))
} finally {
  child.kill()
  await sleep(1500)
  const c = new pg.Client({ ...ADMIN, database: 'postgres' })
  await c.connect()
  await c.query(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => {})
  await c.query(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => {})
  await c.end()
  rmSync(tmp, { recursive: true, force: true })
}
process.exit(results.every((r) => r.ok) ? 0 : 1)
