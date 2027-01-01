import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import type { AssistantFragment, PromptEvent } from '../src/main/parser/transcript'
import { runScan } from '../src/main/scan/scanner'
import { antigravityAdapter, parseAntigravityFile } from '../src/main/sources/antigravity'
import { copilotAdapter, parseCopilotFile } from '../src/main/sources/copilot'
import { geminiAdapter, geminiUsage, parseGeminiFile } from '../src/main/sources/gemini'
import type { SourceFile } from '../src/main/sources/types'

// 全為自製假資料。Gemini 的「header＋$set 使用者訊息」結構與本機實際樣本一致；
// 回應訊息（type: gemini，含 tokens／model）與 Copilot 的 requests 內容為推測格式，本機沒有真實樣本可驗證。
const j = (o: object) => JSON.stringify(o) + '\n'
const file = (over: Partial<SourceFile> = {}): SourceFile => ({ filePath: 'C:\\x\\session-1.jsonl', groupKey: 'proj', subagent: false, size: 0, mtimeMs: 0, ...over })

const geminiHeader = j({ sessionId: 'g-sess-1', projectHash: 'h', startTime: '2026-03-01T10:00:00.000Z', lastUpdated: '2026-03-01T10:00:00.000Z', kind: 'main' })
const gUser = (id: string, ts: string, text: string) => ({ id, timestamp: ts, type: 'user', content: text })
const geminiSet = (...messages: object[]) => j({ $set: { lastUpdated: '2026-03-01T10:05:00.000Z', messages } })

describe('Gemini 解析器', () => {
  it('只有使用者訊息（與本機實際樣本相同結構）：寫入提問，沒有 assistant、沒有用量', () => {
    const r = parseGeminiFile(Buffer.from(geminiHeader + geminiSet(gUser('m1', '2026-03-01T10:01:00.000Z', '你好'))), file({ cwd: 'C:\\work\\demo' }), 0)
    const prompts = r.events.filter((e): e is PromptEvent => e.kind === 'prompt')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toMatchObject({ sessionId: 'g-sess-1', lineUuid: 'm1', text: '你好', cwd: 'C:\\work\\demo', sidechain: false })
    expect(r.events.some((e) => e.kind === 'assistant')).toBe(false)
  })

  it('$set 會整批更新：同一個 id 以最後出現的為準，不重複計算', () => {
    const text =
      geminiHeader + geminiSet(gUser('m1', '2026-03-01T10:01:00.000Z', '第一版')) +
      geminiSet(gUser('m1', '2026-03-01T10:01:00.000Z', '第一版（更新）'), gUser('m2', '2026-03-01T10:02:00.000Z', '第二則'))
    const p = parseGeminiFile(Buffer.from(text), file(), 0).events.filter((e): e is PromptEvent => e.kind === 'prompt')
    expect(p.map((x) => [x.lineUuid, x.text])).toEqual([['m1', '第一版（更新）'], ['m2', '第二則']])
  })

  it('（推測格式）回應訊息帶 model、tokens、toolCalls 時寫入用量與工具', () => {
    const text = geminiHeader + geminiSet(
      gUser('m1', '2026-03-01T10:01:00.000Z', 'q'),
      { id: 'm2', timestamp: '2026-03-01T10:01:05.000Z', type: 'gemini', content: '答', model: 'gemini-test-1',
        tokens: { input: 1000, output: 80, cached: 300, thoughts: 20, tool: 0, total: 1100 }, toolCalls: [{ id: 't1', name: 'read_file' }] }
    )
    const a = parseGeminiFile(Buffer.from(text), file(), 0).events.filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(a).toHaveLength(1)
    expect(a[0]).toMatchObject({ model: 'gemini-test-1', text: '答', usage: { inputTokens: 700, outputTokens: 100, cacheReadTokens: 300 } })
    expect(a[0].toolCalls.map((t) => t.name)).toEqual(['read_file'])
    expect(geminiUsage({})).toBeUndefined()
  })

  it('沒有 sessionId 時以檔名當 session；info 等其他訊息略過；損壞行不讓整檔失敗', () => {
    const text = geminiSet(gUser('m1', '2026-03-01T10:01:00.000Z', 'q'), { id: 'm9', timestamp: '2026-03-01T10:01:00.000Z', type: 'info', content: 'x' }) + '{壞\n'
    const r = parseGeminiFile(Buffer.from(text), file({ filePath: 'C:\\g\\session-abc.jsonl' }), 0)
    expect(r.events.filter((e): e is PromptEvent => e.kind === 'prompt')[0].sessionId).toBe('session-abc')
    expect(r.events.filter((e) => e.kind === 'invalid')).toHaveLength(1)
  })
})

describe('Gemini CLI 的 SKILL（格式未驗證，僅依推測的 toolCalls 結構）', () => {
  it('activate_skill 取 args.name；參數含 SKILL.md 路徑的呼叫取資料夾名稱；其他呼叫不帶 SKILL', () => {
    const text = geminiSet({
      id: 'm1', timestamp: '2026-03-01T10:01:00.000Z', type: 'gemini', content: 'ok',
      toolCalls: [
        { id: 't1', name: 'activate_skill', args: { name: 'plan-pilot' } },
        { id: 't2', name: 'read_file', args: { absolute_path: 'C:\\w\\.gemini\\skills\\debugger\\SKILL.md' } },
        { id: 't3', name: 'read_file', args: { absolute_path: 'C:\\w\\a.ts' } }
      ]
    })
    const a = parseGeminiFile(Buffer.from(text), file(), 0).events.filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(a[0].toolCalls.map((t) => t.skillName)).toEqual(['plan-pilot', 'debugger', undefined])
  })
})

// Antigravity：結構與本機實際樣本一致（step 行、ISO UTC created_at；沒有 model／token）。內容為自製假資料。
const step = (o: object) => j({ status: 'DONE', source: 'MODEL', ...o })
const userStep = (i: number, ts: string, request: string) =>
  step({ step_index: i, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: ts, content: `<USER_REQUEST>\n${request}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: x\n</ADDITIONAL_METADATA>` })
const agFile = (root: string, id: string, name = 'transcript_full.jsonl') => join(root, 'brain', id, '.system_generated', 'logs', name)

describe('Antigravity 解析器', () => {
  const text =
    userStep(0, '2026-08-28T09:26:49Z', '/demo help') +
    step({ step_index: 1, type: 'CHECKPOINT', created_at: '2026-08-28T09:26:50Z', content: 'x' }) +
    step({ step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-08-28T09:26:51Z', content: '好的', thinking: 't' }) +
    step({ step_index: 3, type: 'PLANNER_RESPONSE', created_at: '2026-08-28T09:26:52Z', tool_calls: [{ name: 'list_dir', args: {} }, { args: {} }] }) +
    step({ step_index: 4, type: 'PLANNER_RESPONSE', created_at: 'bad' }) + '{壞\n'
  const parsed = () => parseAntigravityFile(Buffer.from(text), file({ filePath: agFile('C:\\ag', 'conv-1'), cwd: 'C:\\work\\p' }), 0).events

  it('USER_INPUT → 提問（取 USER_REQUEST 內文與斜線指令）；PLANNER_RESPONSE → 回應；session 取自對話目錄', () => {
    const p = parsed().filter((e): e is PromptEvent => e.kind === 'prompt')
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ sessionId: 'conv-1', lineUuid: 'step-0', text: '/demo help', command: 'demo', cwd: 'C:\\work\\p', timestamp: '2026-08-28T09:26:49Z' })
    const a = parsed().filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(a.map((x) => x.lineUuid)).toEqual(['step-2', 'step-3'])
    expect(a[0].text).toBe('好的')
    expect(a[0].usage).toBeUndefined()
    expect(a[0].model).toBeUndefined()
    expect(a[1].toolCalls.map((t) => t.name)).toEqual(['list_dir'])
  })

  it('其他 step、壞時間、壞 JSON 不產生訊息；壞 JSON 標為 invalid', () => {
    const ev = parsed()
    expect(ev.filter((e) => e.kind === 'prompt' || e.kind === 'assistant')).toHaveLength(3)
    expect(ev.filter((e) => e.kind === 'invalid')).toHaveLength(1)
  })

  it('view_file／run_command 讀取 SKILL.md 記為該 SKILL；寫入類工具與說明文字不算', () => {
    const skillText =
      step({
        step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-08-28T09:26:51Z',
        tool_calls: [
          { name: 'view_file', args: { AbsolutePath: 'c:\\work\\p\\.agent\\skills\\repo-update\\SKILL.md', toolSummary: 'View other SKILL.md' } },
          { name: 'view_file', args: { AbsolutePath: 'c:/work/p/.agent/skills/brainstorm/SKILL.md', IsSkillFile: true } },
          { name: 'run_command', args: { CommandLine: 'cat .agent/skills/copywriter/SKILL.md' } },
          { name: 'view_file', args: { AbsolutePath: 'c:\\work\\p\\README.md', toolSummary: 'mentions skills/x/SKILL.md' } },
          { name: 'replace_file_content', args: { TargetFile: 'c:\\work\\p\\.agent\\skills\\edited\\SKILL.md' } },
          { name: 'write_to_file', args: { CodeContent: 'see skills/other/SKILL.md' } }
        ]
      })
    const a = parseAntigravityFile(Buffer.from(skillText), file({ filePath: agFile('C:\\ag', 'conv-1') }), 0).events.filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(a[0].toolCalls.map((t) => t.skillName)).toEqual(['repo-update', 'brainstorm', 'copywriter', undefined, undefined, undefined])
  })

  it('discover：Antigravity 由自己的來源收錄、Gemini 不收；有完整版時略過截斷版；由 Active Document 往上找 .git 推斷專案', async () => {
    const base = mkdtempSync(join(tmpdir(), 'ag-disc-'))
    try {
      const repo = join(base, 'work', 'myrepo')
      mkdirSync(join(repo, '.git'), { recursive: true })
      mkdirSync(join(repo, 'docs'), { recursive: true })
      const root = join(base, 'antigravity-ide')
      const doc = join(repo, 'docs', 'a.md')
      const withDoc = step({ step_index: 0, type: 'USER_INPUT', created_at: '2026-08-28T09:26:49Z', content: `<USER_REQUEST>\nq\n</USER_REQUEST>\nActive Document: ${doc} (LANGUAGE_MARKDOWN)\nCursor` })
      for (const [id, names] of [['c1', ['transcript_full.jsonl', 'transcript.jsonl']], ['c2', ['transcript.jsonl']]] as const) {
        for (const n of names) {
          mkdirSync(join(root, 'brain', id, '.system_generated', 'logs'), { recursive: true })
          writeFileSync(agFile(root, id, n), id === 'c1' ? withDoc : userStep(0, '2026-08-28T09:26:49Z', 'q'))
        }
      }
      mkdirSync(join(root, 'brain', 'c3'), { recursive: true })
      writeFileSync(join(root, 'brain', 'c3', 'transcript.jsonl'), 'x') // 不在 .system_generated/logs 底下，不讀
      expect(await geminiAdapter.discover(base)).toEqual([])
      const found = await antigravityAdapter.discover(base)
      expect(found.map((f) => f.filePath).sort()).toEqual([agFile(root, 'c1'), agFile(root, 'c2', 'transcript.jsonl')].sort())
      const c1 = found.find((f) => f.filePath === agFile(root, 'c1'))!
      expect(c1).toMatchObject({ cwd: repo, groupKey: 'myrepo' })
      expect(found.find((f) => f.filePath !== c1.filePath)).toMatchObject({ cwd: undefined, groupKey: 'antigravity' })
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})

const snapshot = (requests: object[] = []) =>
  j({ kind: 0, v: { version: 3, creationDate: 1772359200000, sessionId: 'c-sess-1', responderUsername: 'GitHub Copilot', requests } })
const request = (over: Record<string, unknown> = {}) => ({
  requestId: 'req-1', timestamp: 1772359260000, message: { text: '解釋這段程式' },
  response: [{ value: '這段程式' }, { kind: 'markdownContent', content: { value: '做了排序。' } }],
  modelId: 'copilot/test-model', result: {}, ...over
})

describe('Copilot Chat 解析器', () => {
  it('requests 為空（與本機實際樣本相同結構）：沒有任何事件', () => {
    const r = parseCopilotFile(Buffer.from(snapshot()), file(), 0)
    expect(r.events.filter((e) => e.kind === 'prompt' || e.kind === 'assistant')).toHaveLength(0)
  })

  it('（推測格式）快照內的 request 轉成提問＋回應，時間取自毫秒時間戳', () => {
    const r = parseCopilotFile(Buffer.from(snapshot([request()])), file({ cwd: 'C:\\work\\demo' }), 0)
    const p = r.events.filter((e): e is PromptEvent => e.kind === 'prompt')
    const a = r.events.filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(p[0]).toMatchObject({ sessionId: 'c-sess-1', text: '解釋這段程式', cwd: 'C:\\work\\demo', timestamp: new Date(1772359260000).toISOString() })
    expect(a[0]).toMatchObject({ text: '這段程式做了排序。', model: 'copilot/test-model', usage: undefined })
  })

  it('（推測格式）後續更新：kind 2 追加 request、kind 1 設定欄位；有 usage 時寫入用量與工具', () => {
    const text =
      snapshot() +
      j({ kind: 2, k: ['requests'], v: [request({ result: { usage: { promptTokens: 500, completionTokens: 40 } },
        response: [{ value: '好' }, { kind: 'toolInvocationSerialized', toolId: 'copilot_readFile', toolCallId: 'tc1' }] })] }) +
      j({ kind: 1, k: ['requests', 0, 'modelId'], v: 'copilot/updated-model' })
    const a = parseCopilotFile(Buffer.from(text), file(), 0).events.filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(a).toHaveLength(1)
    expect(a[0]).toMatchObject({ model: 'copilot/updated-model', usage: { inputTokens: 500, outputTokens: 40 } })
    expect(a[0].toolCalls.map((t) => t.name)).toEqual(['copilot_readFile'])
  })

  it('尚未回應的請求（沒有回應內容、模型、用量）只有提問，不算 assistant 訊息', () => {
    const r = parseCopilotFile(Buffer.from(snapshot([request({ response: [], modelId: undefined })])), file(), 0)
    expect(r.events.filter((e) => e.kind === 'assistant')).toHaveLength(0)
    expect(r.events.filter((e) => e.kind === 'prompt')).toHaveLength(1)
  })

  it('請求沒有時間戳時改用 session 建立時間；兩者都沒有就略過', () => {
    const noTs = request({ requestId: 'req-2', timestamp: undefined })
    const withCreation = parseCopilotFile(Buffer.from(snapshot([noTs])), file(), 0).events.filter((e): e is PromptEvent => e.kind === 'prompt')
    expect(withCreation[0].timestamp).toBe(new Date(1772359200000).toISOString())
    const bare = j({ kind: 0, v: { sessionId: 'c-sess-2', requests: [noTs] } })
    expect(parseCopilotFile(Buffer.from(bare), file(), 0).events.filter((e) => e.kind === 'prompt' || e.kind === 'assistant')).toHaveLength(0)
  })
})

// ---------- 掃描與寫入 ----------
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_gc_${suffix}`, user: `cm_gc_app_${suffix}`, password: 'test-only-password' }
async function probe(): Promise<boolean> {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: 'postgres', connectionTimeoutMillis: 2000 })
  try { await c.connect(); await c.end(); return true } catch { return false }
}
const available = await probe()
async function adminSql(db: string, sql: string) {
  const c = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database: db })
  await c.connect()
  try { await c.query(sql) } finally { await c.end() }
}

describe.skipIf(!available)('Gemini／Copilot 掃描與寫入（需要 PostgreSQL）', () => {
  let pool: pg.Pool
  let root: string
  let gDir: string
  let cDir: string
  const q = async (sql: string) => (await pool.query(sql)).rows

  beforeAll(async () => {
    await migrate(cfg)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
    root = mkdtempSync(join(tmpdir(), 'cm-gc-'))
  })
  afterAll(async () => {
    await pool?.end()
    await adminSql('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await adminSql('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
    rmSync(root, { recursive: true, force: true })
  })
  beforeEach(async () => {
    gDir = mkdtempSync(join(root, 'g-'))
    cDir = mkdtempSync(join(root, 'c-'))
    await adminSql(cfg.database, 'TRUNCATE tool_call, usage, message_part, message, session, project, scan_state, app_setting RESTART IDENTITY CASCADE')
  })

  const writeGemini = (project: string, name: string, content: string, projectRoot = 'C:\\work\\gem') => {
    mkdirSync(join(gDir, project, 'chats'), { recursive: true })
    writeFileSync(join(gDir, project, '.project_root'), projectRoot)
    writeFileSync(join(gDir, project, 'chats', name), content)
  }
  const writeCopilot = (hash: string, name: string, content: string, folder = 'file:///c%3A/work/cop') => {
    mkdirSync(join(cDir, hash, 'chatSessions'), { recursive: true })
    writeFileSync(join(cDir, hash, 'workspace.json'), JSON.stringify({ folder }))
    writeFileSync(join(cDir, hash, 'chatSessions', name), content)
  }

  it('Gemini：以 .project_root 還原專案路徑；只有提問，沒有 usage；重複匯入冪等', async () => {
    writeGemini('liv', 'session-2026-03-01T10-00-a1.jsonl', geminiHeader + geminiSet(gUser('m1', '2026-03-01T10:01:00.000Z', '你好'), gUser('m2', '2026-03-01T10:02:00.000Z', '再問')))
    writeGemini('other', 'notes.jsonl', 'not a session') // 不符合命名規則，不讀
    const roots = [{ adapter: geminiAdapter, root: gDir }]
    const r = await runScan(pool, roots, 'import')
    expect(r.filesTotal).toBe(1)
    expect(r.filesFailed).toBe(0)
    await runScan(pool, roots, 'import')
    expect(await q(`SELECT role, source FROM message ORDER BY ts`)).toEqual([{ role: 'user', source: 'gemini' }, { role: 'user', source: 'gemini' }])
    expect(await q(`SELECT count(*)::int AS n FROM usage`)).toEqual([{ n: 0 }])
    expect(await q(`SELECT folder_key, display_path, source FROM project`)).toEqual([{ folder_key: 'liv', display_path: 'C:\\work\\gem', source: 'gemini' }])
  })

  it('Copilot：只讀 chatSessions 底下的檔案，專案路徑取自 workspace.json；空 requests 不產生訊息', async () => {
    writeCopilot('hash1', 'a.jsonl', snapshot([request()]))
    writeCopilot('hash2', 'empty.jsonl', snapshot())
    const stray = join(cDir, 'hash1', 'other.jsonl')
    writeFileSync(stray, 'x')
    const r = await runScan(pool, [{ adapter: copilotAdapter, root: cDir }], 'import')
    expect(r.filesTotal).toBe(2)
    expect(r.filesFailed).toBe(0)
    expect(await q(`SELECT role, source, model FROM message ORDER BY role`)).toEqual([
      { role: 'assistant', source: 'copilot', model: 'copilot/test-model' },
      { role: 'user', source: 'copilot', model: null }
    ])
    expect(await q(`SELECT count(*)::int AS n FROM usage`)).toEqual([{ n: 0 }])
    const proj = await q(`SELECT folder_key, source FROM project ORDER BY folder_key`)
    expect(proj).toEqual([{ folder_key: 'hash1', source: 'copilot' }])
    expect((await q(`SELECT display_path FROM project`))[0].display_path.toLowerCase()).toContain('cop')
  })

  it('三個來源的目錄都不存在時不報錯', async () => {
    const r = await runScan(pool, [
      { adapter: geminiAdapter, root: join(gDir, 'x') },
      { adapter: copilotAdapter, root: join(cDir, 'x') }
    ], 'incremental')
    expect(r.filesTotal).toBe(0)
    expect(r.filesFailed).toBe(0)
  })
})
