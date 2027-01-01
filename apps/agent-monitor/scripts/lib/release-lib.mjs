// 封裝流程用的純函式（不啟動任何程序），讓 release.mjs 的關鍵邏輯可以單獨測試。
import { createHash } from 'node:crypto'
import { createReadStream, openSync, readSync, closeSync } from 'node:fs'

/** 安裝檔檔名：由 package.json 的 nsis.artifactName 樣板帶入版本與副檔名；沒有設定時用 electron-builder 預設樣式 */
export function installerFileName(pkg, ext = 'exe') {
  const template = pkg.build?.nsis?.artifactName ?? '${productName} Setup ${version}.${ext}'
  return template
    .replaceAll('${productName}', pkg.build?.productName ?? pkg.name)
    .replaceAll('${version}', pkg.version)
    .replaceAll('${ext}', ext)
}

export function sha256File(path) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject)
  })
}

/**
 * 列出 app.asar 內的檔案路徑（以 / 開頭）。asar 開頭是 Pickle 格式的 JSON 標頭：
 * [uint32=4][uint32 pickleSize][uint32 payloadSize][uint32 jsonLength][JSON...]
 */
export function listAsarFiles(asarPath) {
  const fd = openSync(asarPath, 'r')
  try {
    const head = Buffer.alloc(16)
    readSync(fd, head, 0, 16, 0)
    const jsonLength = head.readUInt32LE(12)
    const json = Buffer.alloc(jsonLength)
    readSync(fd, json, 0, jsonLength, 16)
    const out = []
    const walk = (node, prefix) => {
      for (const [name, child] of Object.entries(node.files ?? {})) {
        const p = `${prefix}/${name}`
        if (child.files) walk(child, p)
        else out.push(p)
      }
    }
    walk(JSON.parse(json.toString('utf8')), '')
    return out
  } finally {
    closeSync(fd)
  }
}

/** 安裝檔內不該出現的檔案：設定檔（含密碼）、.env、測試檔、原始碼對應檔。node_modules 內的套件自帶檔案不在此限 */
export function findForbiddenFiles(files) {
  const bad = []
  for (const f of files) {
    const inModules = f.includes('/node_modules/')
    const base = f.slice(f.lastIndexOf('/') + 1)
    if (base === '.env' || base.startsWith('.env.')) bad.push(f)
    else if (!inModules && (base === 'config.json' || /\/tests?\//.test(f) || base.endsWith('.map'))) bad.push(f)
  }
  return bad
}

/** 建置紀錄（release/build-info.json）。只放版本、時間、雜湊與環境版本，不放任何帳密或環境變數 */
export function buildInfo({ version, builtAt, installer, nodeVersion, electronVersion, signed, gates }) {
  return {
    version,
    builtAt,
    installer,
    node: nodeVersion,
    electron: electronVersion,
    signed,
    gates,
    verified: Object.values(gates).every((g) => g.status === 'pass')
  }
}

/** 解析命令列參數 */
export function parseArgs(argv) {
  const flags = new Set(argv)
  return { skipTests: flags.has('--skip-tests'), skipE2e: flags.has('--skip-e2e'), strict: flags.has('--strict') }
}
