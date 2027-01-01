import { parseLine, SOURCE_CLAUDE_CODE } from '../parser/transcript'
import { discoverTranscripts } from '../scan/discover'
import type { SourceAdapter, SourceFile } from './types'

/** Claude Code：~/.claude/projects 底下的 *.jsonl，逐行追加 */
export const claudeAdapter: SourceAdapter = {
  id: SOURCE_CLAUDE_CODE,
  label: 'Claude',
  readMode: 'lines',
  async discover(root: string): Promise<SourceFile[]> {
    const files = await discoverTranscripts(root)
    return files.map((f) => ({
      filePath: f.filePath,
      groupKey: f.folderKey,
      subagent: f.subagent,
      size: f.size,
      mtimeMs: f.mtimeMs
    }))
  },
  parseLine
}
