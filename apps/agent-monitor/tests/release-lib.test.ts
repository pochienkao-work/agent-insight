import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
// @ts-expect-error 純 JS 的封裝腳本模組，沒有型別宣告
import { buildInfo, findForbiddenFiles, installerFileName, listAsarFiles, parseArgs, sha256File } from '../scripts/lib/release-lib.mjs'

const tmp = mkdtempSync(join(tmpdir(), 'release-lib-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

/** 依 asar 的標頭格式組出只有標頭的假檔案（內容不影響清單） */
function fakeAsar(tree: object): string {
  const json = Buffer.from(JSON.stringify({ files: tree }), 'utf8')
  const head = Buffer.alloc(16)
  head.writeUInt32LE(4, 0)
  head.writeUInt32LE(json.length + 8, 4) // pickle 大小
  head.writeUInt32LE(json.length + 4, 8) // payload 大小
  head.writeUInt32LE(json.length, 12) // 字串長度
  const p = join(tmp, `a-${Math.random().toString(36).slice(2)}.asar`)
  writeFileSync(p, Buffer.concat([head, json]))
  return p
}

describe('installerFileName', () => {
  it('依 nsis.artifactName 樣板帶入版本與副檔名', () => {
    const pkg = { name: 'agent-monitor', version: '1.2.3', build: { productName: 'AgentMonitor', nsis: { artifactName: 'AgentMonitor_Setup_${version}.${ext}' } } }
    expect(installerFileName(pkg)).toBe('AgentMonitor_Setup_1.2.3.exe')
    expect(installerFileName(pkg, 'blockmap')).toBe('AgentMonitor_Setup_1.2.3.blockmap')
  })

  it('沒有設定樣板時用 electron-builder 預設樣式', () => {
    expect(installerFileName({ name: 'x', version: '0.1.0', build: { productName: 'Demo' } })).toBe('Demo Setup 0.1.0.exe')
  })
})

describe('sha256File', () => {
  it('計算檔案的 SHA-256', async () => {
    const p = join(tmp, 'hello.txt')
    writeFileSync(p, 'hello')
    expect(await sha256File(p)).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')
  })
})

describe('listAsarFiles', () => {
  it('遞迴列出 asar 內所有檔案路徑', () => {
    const p = fakeAsar({
      out: { files: { main: { files: { 'index.js': {} } }, 'a.css': {} } },
      'package.json': {},
      node_modules: { files: { pg: { files: { 'index.js': {} } } } }
    })
    expect(listAsarFiles(p).sort()).toEqual(['/node_modules/pg/index.js', '/out/a.css', '/out/main/index.js', '/package.json'])
  })
})

describe('findForbiddenFiles', () => {
  it('擋下設定檔、.env、測試檔、.map；node_modules 內套件自帶的檔案不算', () => {
    const files = [
      '/out/main/index.js',
      '/config.json',
      '/out/config.json',
      '/.env',
      '/out/.env.local',
      '/tests/a.test.ts',
      '/out/main/index.js.map',
      '/node_modules/pg/config.json',
      '/node_modules/pg/tests/x.js',
      '/node_modules/pg/dist/a.js.map'
    ]
    expect(findForbiddenFiles(files)).toEqual(['/config.json', '/out/config.json', '/.env', '/out/.env.local', '/tests/a.test.ts', '/out/main/index.js.map'])
  })

  it('乾淨的清單回傳空陣列', () => {
    expect(findForbiddenFiles(['/out/main/index.js', '/resources/icon.png', '/package.json'])).toEqual([])
  })
})

describe('buildInfo 與 parseArgs', () => {
  const base = { version: '0.2.0', builtAt: '2026-10-20T00:00:00.000Z', installer: { file: 'x.exe', bytes: 1, sha256: 'ab' }, nodeVersion: 'v24', electronVersion: '44', signed: false }

  it('所有關卡通過才算 verified；有略過或失敗則為 false', () => {
    expect(buildInfo({ ...base, gates: { a: { status: 'pass' }, b: { status: 'pass' } } }).verified).toBe(true)
    expect(buildInfo({ ...base, gates: { a: { status: 'pass' }, b: { status: 'skipped' } } }).verified).toBe(false)
  })

  it('建置紀錄只含版本、時間、雜湊與環境版本，不含帳密或環境變數', () => {
    const info = buildInfo({ ...base, gates: { a: { status: 'pass' } } })
    expect(Object.keys(info).sort()).toEqual(['builtAt', 'electron', 'gates', 'installer', 'node', 'signed', 'verified', 'version'])
  })

  it('解析 --skip-tests、--skip-e2e、--strict', () => {
    expect(parseArgs([])).toEqual({ skipTests: false, skipE2e: false, strict: false })
    expect(parseArgs(['--skip-tests', '--strict'])).toEqual({ skipTests: true, skipE2e: false, strict: true })
  })
})
