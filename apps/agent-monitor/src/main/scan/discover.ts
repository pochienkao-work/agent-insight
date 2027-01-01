import { readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

export interface TranscriptFile {
  filePath: string
  /** projectsDir 底下的第一層資料夾名稱 */
  folderKey: string
  /** 位於 <session>/subagents/ 之下 */
  subagent: boolean
  size: number
  mtimeMs: number
}

/**
 * 找出 projectsDir 底下所有 *.jsonl（含 subagent 子目錄）。
 * 目錄不存在時回傳空陣列（例如尚未安裝 Claude Code）。
 */
export async function discoverTranscripts(projectsDir: string): Promise<TranscriptFile[]> {
  const out: TranscriptFile[] = []

  async function walk(dir: string): Promise<void> {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (e: any) {
      if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return
      throw e
    }
    for (const e of entries) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        await walk(p)
      } else if (e.isFile() && e.name.endsWith('.jsonl')) {
        const rel = relative(projectsDir, p).split(sep)
        // 直接放在 projectsDir 根目錄的檔案沒有專案資料夾，略過
        if (rel.length < 2) continue
        try {
          const st = await stat(p)
          out.push({
            filePath: p,
            folderKey: rel[0],
            subagent: rel.includes('subagents'),
            size: st.size,
            mtimeMs: Math.floor(st.mtimeMs)
          })
        } catch {
          // 檔案在列舉後被刪除，略過
        }
      }
    }
  }

  await walk(projectsDir)
  return out.sort((a, b) => a.filePath.localeCompare(b.filePath))
}
