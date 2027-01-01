// 合成（假資料）的 Antigravity 對話樣本。結構依本機實際紀錄的欄位編號與鍵名製作，內容全部虛構。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// ---- 最小 protobuf 編碼 ----
function varint(n: number): number[] {
  const out: number[] = []
  let v = n
  while (v >= 128) {
    out.push((v % 128) | 128)
    v = Math.floor(v / 128)
  }
  out.push(v)
  return out
}
const vf = (field: number, n: number): Buffer => Buffer.from([...varint(field * 8), ...varint(n)])
const lf = (field: number, body: Buffer): Buffer => Buffer.concat([Buffer.from([...varint(field * 8 + 2), ...varint(body.length)]), body])

export interface FakeGeneration {
  /** 這次生成產生的 step_index */
  steps: number[]
  model?: string
  /** 省略代表這次生成沒有用量 */
  usage?: { input: number; output: number; cacheRead?: number }
}

export function genMetadata(g: FakeGeneration): Buffer {
  const inner: Buffer[] = []
  if (g.usage) {
    const u = [vf(1, 1000), vf(2, g.usage.input), vf(3, g.usage.output)]
    if (g.usage.cacheRead) u.push(vf(5, g.usage.cacheRead))
    u.push(vf(9, g.usage.output), vf(10, 0))
    inner.push(lf(4, Buffer.concat(u)))
  }
  if (g.model) inner.push(lf(19, Buffer.from(g.model)))
  const top = [lf(1, Buffer.concat(inner))]
  if (g.steps.length) top.push(lf(2, Buffer.from(g.steps.flatMap(varint))))
  return Buffer.concat(top)
}

export function writeConversationDb(path: string, generations: (FakeGeneration | Buffer)[]): void {
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))')
  const ins = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
  generations.forEach((g, i) => ins.run(i, Buffer.isBuffer(g) ? g : genMetadata(g)))
  db.close()
}

export function writeSummariesDb(path: string, rows: { id: string; parentId?: string; agentName?: string; title?: string; preview?: string }[]): void {
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY,
    parent_conversation_id text NOT NULL DEFAULT '', agent_name text NOT NULL DEFAULT '',
    title text NOT NULL DEFAULT '', preview text NOT NULL DEFAULT '')`)
  const ins = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)')
  for (const r of rows) ins.run(r.id, r.parentId ?? '', r.agentName ?? '', r.title ?? '', r.preview ?? '')
  db.close()
}

export const step = (index: number, type: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ step_index: index, source: 'MODEL', type, status: 'DONE', created_at: `2026-11-20T10:${String(index).padStart(2, '0')}:00Z`, ...extra }) + '\n'

export const userStep = (index: number, text: string): string =>
  step(index, 'USER_INPUT', { source: 'USER_EXPLICIT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n</ADDITIONAL_METADATA>` })

/** 在 root（例如 <tmp>/.gemini/antigravity）底下建立一個對話；回傳 transcript 路徑 */
export function writeConversation(root: string, id: string, transcript: string, generations?: (FakeGeneration | Buffer)[]): string {
  const logs = join(root, 'brain', id, '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  const path = join(logs, 'transcript_full.jsonl')
  writeFileSync(path, transcript)
  if (generations) {
    mkdirSync(join(root, 'conversations'), { recursive: true })
    writeConversationDb(join(root, 'conversations', `${id}.db`), generations)
  }
  return path
}
