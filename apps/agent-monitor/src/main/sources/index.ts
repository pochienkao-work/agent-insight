import { homedir } from 'node:os'
import { join } from 'node:path'
import { defaultCopilotDir, type ScanConfig } from '../config'
import { antigravityAdapter } from './antigravity'
import { claudeAdapter } from './claude'
import { codexAdapter } from './codex'
import { copilotAdapter } from './copilot'
import { geminiAdapter } from './gemini'
import type { SourceAdapter, SourceId, SourceRoot } from './types'

export type { SourceAdapter, SourceFile, SourceId, SourceRoot, ParsedFile } from './types'

/** 已註冊的來源；新增來源時在這裡登錄 */
export const ADAPTERS: Record<string, SourceAdapter> = {
  [claudeAdapter.id]: claudeAdapter,
  [codexAdapter.id]: codexAdapter,
  [geminiAdapter.id]: geminiAdapter,
  [antigravityAdapter.id]: antigravityAdapter,
  [copilotAdapter.id]: copilotAdapter
}

export function getAdapter(id: SourceId | string): SourceAdapter | undefined {
  return ADAPTERS[id]
}

export const defaultCodexDir = (): string => join(homedir(), '.codex', 'sessions')

/** 依設定組出要掃描的來源與目錄；某個目錄不存在不會是錯誤（例如尚未安裝該 Agent） */
export function buildSourceRoots(scan: ScanConfig): SourceRoot[] {
  const gemini = join(homedir(), '.gemini')
  // Gemini CLI（tmp）以及整個 ~/.gemini；彼此涵蓋的檔案由 runScan 依路徑去重
  const geminiRoots = [...new Set([scan.geminiDir || join(gemini, 'tmp'), gemini])]
  // Antigravity 的各應用目錄都在 ~/.gemini 底下；曾以 geminiDir 指向 Antigravity 目錄的設定仍然有效
  const antigravityRoots = [...new Set([scan.antigravityDir || gemini, ...(scan.geminiDir ? [scan.geminiDir] : [])])]
  return [
    { adapter: claudeAdapter, root: scan.projectsDir },
    { adapter: codexAdapter, root: scan.codexDir || defaultCodexDir() },
    ...geminiRoots.map((root) => ({ adapter: geminiAdapter, root })),
    ...antigravityRoots.map((root) => ({ adapter: antigravityAdapter, root })),
    { adapter: copilotAdapter, root: scan.copilotDir || defaultCopilotDir() }
  ]
}
