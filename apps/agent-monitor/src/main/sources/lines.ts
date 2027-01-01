import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

const NEWLINE = 0x0a

/** 逐行走訪 Buffer，並回傳每一行起始的 byte offset（不含結尾換行） */
export function* linesWithOffset(buf: Buffer): Generator<{ text: string; start: number }> {
  let start = 0
  while (start < buf.length) {
    let end = buf.indexOf(NEWLINE, start)
    if (end < 0) end = buf.length
    yield { text: buf.toString('utf8', start, end), start }
    start = end + 1
  }
}

/** 遞迴找出 dir 底下符合條件的檔案；目錄不存在時回傳空陣列 */
export async function walkFiles(
  dir: string,
  match: (name: string) => boolean
): Promise<{ path: string; size: number; mtimeMs: number }[]> {
  const out: { path: string; size: number; mtimeMs: number }[] = []
  async function walk(d: string): Promise<void> {
    let entries
    try {
      entries = await readdir(d, { withFileTypes: true })
    } catch (e: any) {
      if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return
      throw e
    }
    for (const e of entries) {
      const p = join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else if (e.isFile() && match(e.name)) {
        try {
          const st = await stat(p)
          out.push({ path: p, size: st.size, mtimeMs: Math.floor(st.mtimeMs) })
        } catch {
          // 檔案在列舉後被刪除，略過
        }
      }
    }
  }
  await walk(dir)
  return out.sort((a, b) => a.path.localeCompare(b.path))
}
