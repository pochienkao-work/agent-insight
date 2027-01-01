// 比對兩份彙總；只印數字與差異筆數，不印任何內容
import { readFileSync } from 'node:fs'
const [a, b] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, 'utf8')))
const num = (v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)
let diffs = 0
const row = (label, x, y) => {
  const same = JSON.stringify(num(x)) === JSON.stringify(num(y))
  if (!same) diffs++
  console.log(`${same ? 'OK  ' : 'DIFF'} ${label}: AgentMonitor=${JSON.stringify(x)} AgentInsight=${JSON.stringify(y)}`)
}
row('身分一致', JSON.stringify(a.identity) === JSON.stringify(b.identity), true)
row('掃描失敗檔數', a.failed, b.failed)
for (const source of new Set([...a.tables, ...b.tables].map((t) => t.source))) {
  const x = a.tables.find((t) => t.source === source) ?? {}
  const y = b.tables.find((t) => t.source === source) ?? {}
  for (const k of Object.keys({ ...x, ...y }).filter((k) => k !== 'source')) row(`${source}.${k}`, x[k], y[k])
}
for (const name of ['keys', 'toolKeys']) {
  const x = new Set(a[name].map((r) => r.k))
  const y = new Set(b[name].map((r) => r.k))
  row(`${name} 只在 AgentMonitor`, [...x].filter((k) => !y.has(k)).length, 0)
  row(`${name} 只在 AgentInsight`, [...y].filter((k) => !x.has(k)).length, 0)
}
const fields = ['input', 'output', 'cacheCreation', 'cacheRead', 'total', 'messages', 'costUsd', 'unpricedMessages', 'costAvailable', 'costIncomplete', 'estimatedCostUsd', 'estimatedMessages']
for (const k of fields) row(`今日.${k}`, a.today.tokens[k], b.today.tokens[k])
for (const k of fields) row(`全部.${k}`, a.allTime[k], b.allTime[k])
for (const s of new Set([...a.today.bySource, ...b.today.bySource].map((t) => t.source)))
  for (const k of ['prompts', 'sessions', 'messages', 'total', 'hasTokens'])
    row(`今日.${s}.${k}`, a.today.bySource.find((t) => t.source === s)?.[k], b.today.bySource.find((t) => t.source === s)?.[k])
// 畫面統計逐欄比較。忽略各資料庫自有的 id 與時區標籤；同分項目的排列順序不視為差異。只印路徑與筆數，不印內容
const canon = (v) => {
  if (Array.isArray(v)) return v.map(canon).map((x) => JSON.stringify(x)).sort()
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.keys(v).filter((k) => !['projectId', 'timezone'].includes(k) && v[k] !== null && v[k] !== undefined).sort().map((k) => [k, canon(v[k])]))
  return num(v)
}
// 找出哪些欄位不同：只印欄位路徑、型別與數值，不印字串內容
function explain(x, y, path = '') {
  if (Array.isArray(x) && Array.isArray(y)) {
    const key = (r) => String(r?.folderKey ?? '') + '|' + String(r?.source ?? '') + '|' + String(r?.skill ?? r?.name ?? '')
    if (x.length !== y.length) return [`${path} 筆數 ${x.length} / ${y.length}`]
    const sorted = (l) => [...l].sort((p, q) => key(p).localeCompare(key(q)))
    const [sx, sy] = [sorted(x), sorted(y)]
    return sx.flatMap((v, i) => explain(v, sy[i], path + '[]'))
  }
  if (x && y && typeof x === 'object' && typeof y === 'object')
    return Object.keys({ ...x, ...y }).filter((k) => !['projectId', 'timezone'].includes(k)).flatMap((k) => explain(x[k], y[k], `${path}.${k}`))
  const same = JSON.stringify(num(x ?? null)) === JSON.stringify(num(y ?? null))
  const show = (v) => (typeof v === 'number' || typeof v === 'boolean' || v == null ? String(v) : typeof v)
  return same ? [] : [`${path}: ${show(x)} / ${show(y)}`]
}
for (const name of Object.keys(a.views)) {
  const x = JSON.stringify(canon(a.views[name]))
  const y = JSON.stringify(canon(b.views?.[name]))
  if (x !== y) diffs++
  console.log(`${x === y ? 'OK  ' : 'DIFF'} 畫面統計 ${name}（${x.length} / ${y?.length} 字元）`)
  if (x !== y) for (const line of new Set(explain(a.views[name], b.views[name]))) console.log('       ' + line)
}
console.log(`差異 ${diffs} 項`)
process.exitCode = diffs ? 1 : 0
