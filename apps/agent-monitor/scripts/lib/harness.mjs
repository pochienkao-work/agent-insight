// 端到端驗證共用工具：隔離的暫存資料庫與 transcript、啟動真正的 Electron、以 Chrome DevTools Protocol 操作畫面。
// 全部使用假資料，不會碰到真實的 ~/.claude 與開發用資料庫。
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

export const appDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const ADMIN = { host: '127.0.0.1', port: 5433, user: 'cm_admin', password: 'dev-admin-change-me' }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export const line = (o) => JSON.stringify(o) + '\n'
export const prompt = (session, text, ts, over = {}) =>
  line({ type: 'user', sessionId: session, uuid: `u-${session}-${ts}-${text.length}`, timestamp: ts, cwd: 'C:\\demo\\alpha', isSidechain: false, message: { role: 'user', content: text }, ...over })
export const answer = (session, id, text, ts, over = {}, usage = [10, 20, 30, 40], model = 'model-a', tools = []) =>
  line({
    type: 'assistant', sessionId: session, uuid: `a-${id}-${ts}-${text.length}`, timestamp: ts, cwd: 'C:\\demo\\alpha', isSidechain: false, ...over,
    message: { id, role: 'assistant', model, content: [{ type: 'text', text }, ...tools],
      usage: { input_tokens: usage[0], output_tokens: usage[1], cache_creation_input_tokens: usage[2], cache_read_input_tokens: usage[3] } }
  })

export function createWorkspace({ intervalMinutes = 1 } = {}) {
  const suffix = randomBytes(4).toString('hex')
  const DB = `cm_e2e_${suffix}`
  const ROLE = `cm_e2e_app_${suffix}`
  const tmp = mkdtempSync(join(tmpdir(), 'cm-e2e-'))
  const projects = join(tmp, 'projects')
  mkdirSync(projects, { recursive: true })
  const configPath = join(tmp, 'config.json')
  writeFileSync(
    configPath,
    JSON.stringify({
      database: { host: ADMIN.host, port: ADMIN.port, database: DB, user: ROLE, password: 'e2e-only-password', adminUser: ADMIN.user, adminPassword: ADMIN.password },
      scan: { intervalMinutes, projectsDir: projects, codexDir: join(tmp, 'codex'), geminiDir: join(tmp, 'gemini'), antigravityDir: join(tmp, 'antigravity'), copilotDir: join(tmp, 'copilot') }
    })
  )
  async function q(sql, params = []) {
    const c = new pg.Client({ ...ADMIN, database: DB })
    await c.connect()
    try { return (await c.query(sql, params)).rows } finally { await c.end() }
  }
  async function cleanup() {
    const c = new pg.Client({ ...ADMIN, database: 'postgres' })
    await c.connect()
    await c.query(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => {})
    await c.query(`DROP ROLE IF EXISTS "${ROLE}"`).catch(() => {})
    await c.end()
    rmSync(tmp, { recursive: true, force: true })
  }
  return { DB, ROLE, tmp, projects, configPath, q, cleanup }
}

export function launchApp(configPath, { debugPort, quitSec = 300 } = {}) {
  const env = { ...process.env, AGENT_MONITOR_CONFIG: configPath, AGENT_MONITOR_AUTO_QUIT_SEC: String(quitSec) }
  delete env.ELECTRON_RUN_AS_NODE
  const args = ['.']
  if (debugPort) args.push(`--remote-debugging-port=${debugPort}`)
  const child = spawn(join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe'), args, { cwd: appDir, env })
  const app = { child, log: '' }
  child.stdout.on('data', (d) => (app.log += d))
  child.stderr.on('data', (d) => (app.log += d))
  return app
}

export async function waitFor(fn, timeoutMs, label) {
  const t0 = Date.now()
  let lastErr
  while (Date.now() - t0 < timeoutMs) {
    try { const v = await fn(); if (v) return Date.now() - t0 } catch (e) { lastErr = e }
    await sleep(500)
  }
  throw new Error(`逾時：${label}${lastErr ? `（${lastErr.message}）` : ''}`)
}

/** 最小的 CDP 用戶端：連到第一個頁面，提供 evaluate 與截圖 */
export async function connectPage(port) {
  let target
  await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
    target = list.find((t) => t.type === 'page')
    return target
  }, 30_000, '取得畫面偵錯連線')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP 連線失敗')) })
  let id = 0
  const pending = new Map()
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  }
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id
      pending.set(i, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)))
      ws.send(JSON.stringify({ id: i, method, params }))
    })
  await send('Runtime.enable')
  await send('Page.enable')
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  return {
    evaluate,
    exists: (sel) => evaluate(`!!document.querySelector(${JSON.stringify(sel)})`),
    text: (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? null`),
    click: (sel) => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('找不到 ${sel}'); e.click(); return true })()`),
    setValue: (sel, v) =>
      evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('找不到 ${sel}'); e.value = ${JSON.stringify(String(v))}; e.dispatchEvent(new Event('input', { bubbles: true })); return true })()`),
    goto: async (hash) => { await evaluate(`location.hash = ${JSON.stringify(hash)}`); await sleep(400) },
    // 「設定」需經使用者選單輸入管理者密碼才能開啟（預設密碼 #6225）
    openSettings: async (password = '#6225') => {
      await evaluate(`document.querySelector('[data-testid=user-button]').click()`)
      await sleep(150)
      await evaluate(`document.querySelector('[data-testid=user-settings]').click()`)
      await sleep(150)
      await evaluate(`(() => { const e = document.querySelector('[data-testid=unlock-password]'); e.value = ${JSON.stringify(password)}; e.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-testid=unlock-submit]').click(); return true })()`)
      await sleep(600)
    },
    screenshot: async (file) => {
      const r = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(file, Buffer.from(r.data, 'base64'))
    },
    close: () => ws.close()
  }
}

export function reporter() {
  const results = []
  return {
    check(name, ok, detail = '') {
      results.push({ name, ok })
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`)
    },
    allOk: () => results.every((r) => r.ok)
  }
}
