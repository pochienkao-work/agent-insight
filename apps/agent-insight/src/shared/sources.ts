// 來源 Agent 的代碼與顯示名稱（主程序與畫面共用）

export const SOURCE_ANTIGRAVITY = 'antigravity'
export const SOURCE_IDS = ['claude-code', 'codex', 'gemini', SOURCE_ANTIGRAVITY, 'copilot'] as const
export type SourceId = (typeof SOURCE_IDS)[number]

/** 畫面上的 Agent 篩選：全部或單一來源 */
export type AgentFilter = 'all' | SourceId

export const SOURCE_LABELS: Record<SourceId, string> = {
  'claude-code': 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
  copilot: 'Copilot'
}

export const isSourceId = (v: unknown): v is SourceId => SOURCE_IDS.includes(v as SourceId)
export const isAgentFilter = (v: unknown): v is AgentFilter => v === 'all' || isSourceId(v)

/** 來源本身的驗證限制；畫面上顯示該來源時一併註明 */
export const SOURCE_NOTES: Partial<Record<SourceId, string>> = {
  antigravity: 'The meaning of Antigravity model and token fields is unverified. The desktop app and CLI are unverified (no samples).'
}

/** 該來源的紀錄是否預期含 token 用量（Gemini、Copilot 目前只有次數與時間） */
export const SOURCE_HAS_TOKENS: Record<SourceId, boolean> = { 'claude-code': true, codex: true, gemini: false, antigravity: true, copilot: false }
