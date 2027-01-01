// 一個指令封裝 AgentMonitor 安裝檔：前置檢查 → 型別檢查與測試 → 建置 → 打包 → 安裝檔內容檢查 → 打包版驗證 → 建置紀錄。
// 任何一關失敗就停下並說明是哪一關。
//
// 用法：pnpm release [--skip-tests] [--skip-e2e] [--strict]
//   --skip-tests  略過 typecheck 與單元測試（該關記為 skipped，不算通過）
//   --skip-e2e    略過打包版端對端驗證（記為 skipped，不算通過）
//   --strict      有任何關卡是 skipped 就以失敗結束（預設只警告，並在 build-info.json 標示 verified: false）
//
// 打包版端對端驗證需要資料庫（pnpm db:up，埠 5433）；連不上時該關記為 skipped（驗證缺口），不會假裝通過。
// 安裝檔未簽章。這個流程不會執行安裝程式，也不會碰到真實的使用者資料。
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildInfo, findForbiddenFiles, installerFileName, listAsarFiles, parseArgs, sha256File } from './lib/release-lib.mjs'

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const releaseDir = join(appDir, 'release')
const opts = parseArgs(process.argv.slice(2))
const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'))
const installerName = installerFileName(pkg)
const installerPath = join(releaseDir, installerName)
const gates = {}
const started = Date.now()

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE // 某些終端機會設定，會讓 Electron 被當成 Node 執行

function log(msg) {
  console.log(`[release] ${msg}`)
}

function run(cmd, args, label) {
  return new Promise((resolve) => {
    log(`${label}：${cmd} ${args.join(' ')}`)
    const child = spawn(cmd, args, { cwd: appDir, env, stdio: 'inherit', shell: true })
    child.on('exit', (code) => resolve(code === 0))
  })
}

async function gate(name, fn) {
  const t0 = Date.now()
  let result
  try {
    result = await fn()
  } catch (e) {
    result = { status: 'fail', detail: String(e?.message ?? e) }
  }
  gates[name] = { ...result, seconds: Math.round((Date.now() - t0) / 100) / 10 }
  const mark = { pass: '通過', skipped: '略過（驗證缺口）', fail: '失敗' }[result.status]
  log(`關卡「${name}」${mark}${result.detail ? '：' + result.detail : ''}`)
  if (result.status === 'fail') fail(name)
}

function fail(name) {
  log(`在「${name}」失敗，停止封裝。`)
  process.exit(1)
}

const pass = (detail) => ({ status: 'pass', detail })
const skipped = (detail) => ({ status: 'skipped', detail })
const failed = (detail) => ({ status: 'fail', detail })

function dbReachable(port = 5433, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.connect({ port, host })
    s.setTimeout(2000)
    s.on('connect', () => (s.destroy(), resolve(true)))
    s.on('error', () => resolve(false))
    s.on('timeout', () => (s.destroy(), resolve(false)))
  })
}

function signatureStatus(file) {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-AuthenticodeSignature -LiteralPath '${file}').Status`], { encoding: 'utf8' })
  return (r.stdout ?? '').trim() || 'Unknown'
}

log(`AgentMonitor ${pkg.version} → ${installerName}`)

await gate('前置檢查', async () => {
  const tl = spawnSync('tasklist', ['/FI', 'IMAGENAME eq AgentMonitor.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' })
  if ((tl.stdout ?? '').includes('AgentMonitor.exe')) return failed('偵測到 AgentMonitor.exe 正在執行（已安裝版或先前的打包版），請先關閉再封裝')
  rmSync(releaseDir, { recursive: true, force: true }) // 清掉舊產物，避免混入舊版本檔案
  return pass()
})

if (opts.skipTests) {
  gates['型別檢查與測試'] = { status: 'skipped', detail: '--skip-tests', seconds: 0 }
  log('關卡「型別檢查與測試」略過（--skip-tests）')
} else {
  await gate('型別檢查與測試', async () => ((await run('pnpm', ['typecheck'], '型別檢查')) && (await run('pnpm', ['test'], '單元測試')) ? pass() : failed('typecheck 或 test 未通過')))
}

await gate('建置', async () => ((await run('pnpm', ['build'], '建置')) ? pass() : failed('pnpm build 失敗')))

await gate('打包', async () => {
  // --publish never：npm 事件名稱是 release 時，electron-builder 會隱含啟用發佈，這裡明確關閉（只產生本機安裝檔）
  if (!(await run('pnpm', ['exec', 'electron-builder', '--win', '--publish', 'never'], '打包'))) return failed('electron-builder 失敗')
  if (!existsSync(installerPath)) return failed(`找不到預期的安裝檔 ${installerName}（請檢查 package.json 的 build.nsis.artifactName）`)
  return pass(`${installerName}（${(statSync(installerPath).size / 1024 / 1024).toFixed(1)} MB）`)
})

await gate('安裝檔內容檢查', async () => {
  const asar = join(releaseDir, 'win-unpacked', 'resources', 'app.asar')
  if (!existsSync(asar)) return failed('找不到 app.asar')
  const files = listAsarFiles(asar)
  const bad = findForbiddenFiles(files)
  if (bad.length > 0) return failed(`app.asar 內含不該打包的檔案：${bad.slice(0, 5).join(', ')}`)
  const need = ['/resources/icon.png', '/resources/tray.png', '/out/main/index.js']
  const missing = need.filter((f) => !files.includes(f))
  if (missing.length > 0) return failed(`app.asar 缺少：${missing.join(', ')}`)
  return pass(`${files.length} 個檔案，無設定檔、.env、測試檔`)
})

if (opts.skipE2e) {
  gates['打包版驗證'] = { status: 'skipped', detail: '--skip-e2e', seconds: 0 }
  log('關卡「打包版驗證」略過（--skip-e2e）')
} else {
  await gate('打包版驗證', async () => {
    if (!(await dbReachable())) return skipped('連不上資料庫（127.0.0.1:5433），請先 pnpm db:up；打包版未經端對端驗證')
    return (await run('node', ['scripts/e2e-packaged.mjs'], '打包版端對端驗證')) ? pass() : failed('e2e-packaged 未通過')
  })
}

await gate('建置紀錄', async () => {
  const sha256 = await sha256File(installerPath)
  const electronPkg = JSON.parse(readFileSync(join(appDir, 'node_modules', 'electron', 'package.json'), 'utf8'))
  const info = buildInfo({
    version: pkg.version,
    builtAt: new Date().toISOString(),
    installer: { file: installerName, bytes: statSync(installerPath).size, sha256 },
    nodeVersion: process.version,
    electronVersion: electronPkg.version,
    signed: signatureStatus(installerPath) === 'Valid',
    gates
  })
  writeFileSync(join(releaseDir, 'build-info.json'), JSON.stringify(info, null, 2) + '\n', 'utf8')
  return pass(`release/build-info.json（SHA-256 ${sha256.slice(0, 12)}…）`)
})

const gaps = Object.entries(gates).filter(([, g]) => g.status === 'skipped').map(([n]) => n)
const secs = Math.round((Date.now() - started) / 1000)
log(`完成，共 ${secs} 秒。安裝檔：release/${installerName}`)
if (gaps.length > 0) {
  log(`⚠ 驗證缺口：${gaps.join('、')}。此安裝檔尚未完整驗證（build-info.json 的 verified 為 false）。`)
  if (opts.strict) process.exit(2)
}
log('提醒：安裝檔未簽章，Windows SmartScreen 可能顯示警告；尚未在乾淨的 Windows 環境實測安裝與解除安裝。')
