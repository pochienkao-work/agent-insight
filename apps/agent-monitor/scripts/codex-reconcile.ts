// Codex 用量對帳（內部一致性）：逐一讀取 ~/.codex/sessions 的 rollout，比較「rollout 自己回報的累計 token」與「本解析器記錄的合計」。
// 用法：npx vite-node scripts/codex-reconcile.ts [rollout 根目錄]
// 只輸出次數與數字，不輸出任何對話內容。.jsonl.zst 在記憶體中解壓（不寫檔）。
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { reconcileCodexRollout } from '../src/main/sources/codex'
import { walkFiles } from '../src/main/sources/lines'

const root = process.argv[2] ?? join(homedir(), '.codex', 'sessions')
const files = await walkFiles(root, (n) => /^rollout-.*\.jsonl(\.zst)?$/.test(n))
let ok = 0
let mismatch = 0
let skipped = 0
for (const f of files) {
  let buf = await readFile(f.path)
  if (f.path.endsWith('.zst')) {
    try {
      buf = zstdDecompressSync(buf)
    } catch {
      skipped++
      continue
    }
  }
  const r = reconcileCodexRollout(buf)
  if (r.reported === 0 && r.recorded === 0) continue
  const same = r.diff === 0
  same ? ok++ : mismatch++
  console.log(`${same ? 'OK ' : 'DIFF'} ${basename(f.path)} reported=${r.reported} recorded=${r.recorded} diff=${r.diff} calls=${r.calls}`)
}
console.log(`\n一致 ${ok}、不一致 ${mismatch}、無法解壓而略過 ${skipped}（共 ${files.length} 檔）。`)
console.log('注意：這只驗證解析器與 rollout 自身的累計值一致，不等於與 OpenAI 帳單或 Codex 介面顯示的數字一致。')
process.exitCode = mismatch > 0 ? 1 : 0
