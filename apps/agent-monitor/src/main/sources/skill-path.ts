// 從工具呼叫的參數中辨識「讀取 SKILL.md」，並取出 SKILL 名稱（緊鄰 SKILL.md 的上層資料夾）。
// Codex、Antigravity 都沒有專屬的 SKILL 欄位，只能由讀檔路徑推斷（見 agent-skill-detect-20261020 step-001）。
// 路徑可能是 \ 或 /，經過 JSON 跳脫後會出現連續多個 \，所以分隔符號容許重複。

const SKILL_FILE = /([^\\/'"\s*:]+)[\\/]+SKILL\.md/gi

/** 文字中所有 SKILL.md 的上層資料夾名稱（去重、保持出現順序） */
export function skillNamesInText(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(SKILL_FILE)) if (!out.includes(m[1])) out.push(m[1])
  return out
}
