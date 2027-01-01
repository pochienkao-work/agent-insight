import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import type { AssistantFragment, PromptEvent } from '../src/main/parser/transcript'
import { runScan } from '../src/main/scan/scanner'
import { claudeAdapter } from '../src/main/sources/claude'
import { codexAdapter, groupKeyOfCwd, isInjectedUserText, parseCodexFile, readCodexTitles, slashCommandOf, toUsage } from '../src/main/sources/codex'
import type { TitleEvent } from '../src/main/parser/transcript'

// ---------- 假資料產生器（全為自製，不含真實內容；欄位結構依實際 Codex 紀錄的結構調查） ----------
const RID = '0000aaaa-0000-0000-0000-000000000001'
let ord = 0
const line = (type: string, payload: Record<string, unknown>, ts = '2026-03-01T10:00:00.000Z') =>
  JSON.stringify({ ordinal: ord++, timestamp: ts, type, payload }) + '\n'

const meta = (over: Record<string, unknown> = {}) =>
  line('session_meta', { id: RID, session_id: RID, cwd: 'C:\\work\\demo', originator: 'codex_vscode', source: 'vscode', ...over })
const turn = (model = 'gpt-test-1') => line('turn_context', { turn_id: 't1', model, cwd: 'C:\\work\\demo' })
const user = (text: string) => line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
const assistant = (text: string) => line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
const call = (name: string, id: string, type = 'function_call') => line('response_item', { type, name, call_id: id })
const usageOf = (input: number, cached: number, output: number, reasoning = 0) => ({
  input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0,
  output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output
})
const tokens = (last: ReturnType<typeof usageOf>, total: number) =>
  line('event_msg', { type: 'token_count', info: { last_token_usage: last, total_token_usage: { total_tokens: total } } })

const parse = (text: string, emitFrom = 0) => parseCodexFile(Buffer.from(text), { filePath: 'x', groupKey: '', subagent: false, size: 0, mtimeMs: 0 }, emitFrom)
const fragments = (text: string, emitFrom = 0) => parse(text, emitFrom).events.filter((e): e is AssistantFragment => e.kind === 'assistant')
const prompts = (text: string) => parse(text).events.filter((e): e is PromptEvent => e.kind === 'prompt')

describe('Codex 解析器', () => {
  it('一次模型呼叫（token_count）對應一則 assistant 訊息：文字、工具、模型、用量', () => {
    const f = fragments(
      meta() + turn() + user('請整理用量') + assistant('好的') + call('shell_command', 'c1') + call('apply_patch', 'c2', 'custom_tool_call') +
        tokens(usageOf(1000, 400, 50), 1050)
    )
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({
      sessionId: RID, model: 'gpt-test-1', sidechain: false, text: '好的',
      usage: { inputTokens: 600, outputTokens: 50, cacheCreationTokens: 0, cacheReadTokens: 400 }
    })
    expect(f[0].toolCalls.map((t) => t.name)).toEqual(['shell_command', 'apply_patch'])
    expect(f[0].toolCalls[0].toolUseId).toBe(`${RID}:c1`) // 加上 rollout id 避免不同檔案的 call_id 撞號
  })

  it('累計值沒變的重複 token_count 只算一次', () => {
    const t = tokens(usageOf(100, 0, 10), 110)
    const f = fragments(meta() + turn() + assistant('a') + t + t + t)
    expect(f).toHaveLength(1)
  })

  it('累計值增加才記入，每次記入該次呼叫（last）的用量', () => {
    const f = fragments(
      meta() + turn() + assistant('a') + tokens(usageOf(100, 0, 10), 110) + assistant('b') + tokens(usageOf(120, 100, 20), 250)
    )
    expect(f.map((x) => x.usage)).toEqual([
      { inputTokens: 100, outputTokens: 10, cacheCreationTokens: 0, cacheReadTokens: 0 },
      { inputTokens: 20, outputTokens: 20, cacheCreationTokens: 0, cacheReadTokens: 100 }
    ])
    expect(f[1].text).toBe('b')
  })

  it('reasoning tokens 已含在 output 內，不重複加總', () => {
    expect(toUsage(usageOf(100, 0, 80, 60)).outputTokens).toBe(80)
  })

  it('info 為 null 的 token_count 略過', () => {
    const f = fragments(meta() + turn() + assistant('a') + line('event_msg', { type: 'token_count', info: null }))
    expect(f).toHaveLength(0)
  })

  it('自動注入的 user 訊息不算提問，真正的提問保留', () => {
    const p = prompts(
      meta() + user('<environment_context>\n  <cwd>x</cwd>\n</environment_context>') + user('# AGENTS.md instructions for x\n...') +
        user('<skill>\n<name>a</name>\n</skill>') + user('<div> 這段 HTML 怎麼寫？') + user('幫我看這個錯誤')
    )
    expect(p.map((x) => x.text)).toEqual(['<div> 這段 HTML 怎麼寫？', '幫我看這個錯誤'])
    expect(isInjectedUserText('<recommended_plugins>...')).toBe(true)
    expect(isInjectedUserText('<div>hi</div>')).toBe(false)
  })

  it('讀取 SKILL.md 的工具呼叫記為該 SKILL（custom_tool_call 的 input，多層跳脫的 Windows 路徑）', () => {
    const readSkill = (id: string, path: string) =>
      line('response_item', {
        type: 'custom_tool_call', name: 'exec', call_id: id,
        input: `const r = await tools.shell_command(${JSON.stringify({ command: `Get-Content -Raw '${path}'` })})`
      })
    const f = fragments(
      meta() + turn() + assistant('a') +
        readSkill('c1', 'C:\\\\Users\\\\demo\\\\.codex\\\\skills\\\\plan-pilot\\\\SKILL.md') +
        readSkill('c2', 'C:\\Users\\demo\\.codex\\skills\\.system\\imagegen\\SKILL.md') +
        call('shell_command', 'c3') +
        tokens(usageOf(10, 0, 1), 11)
    )
    expect(f[0].toolCalls.map((t) => t.skillName)).toEqual(['plan-pilot', 'imagegen', undefined])
  })

  it('function_call 的 arguments 讀取 SKILL.md 也能辨識；沒讀 SKILL.md 的呼叫不帶 SKILL', () => {
    const f = fragments(
      meta() + turn() + assistant('a') +
        line('response_item', { type: 'function_call', name: 'shell_command', call_id: 'c1', arguments: '{"command":"cat /home/u/.codex/skills/brainstorm/SKILL.md"}' }) +
        line('response_item', { type: 'function_call', name: 'shell_command', call_id: 'c2', arguments: '{"command":"ls skills"}' }) +
        tokens(usageOf(10, 0, 1), 11)
    )
    expect(f[0].toolCalls.map((t) => t.skillName)).toEqual(['brainstorm', undefined])
  })

  it('<skill> 注入訊息不算提問，但記為該 SKILL 的使用', () => {
    const text = parse(
      meta() + turn() + user('<skill>\n<name>copywriter</name>\n<path>/x/SKILL.md</path>\n</skill>') + assistant('a') + tokens(usageOf(10, 0, 1), 11)
    )
    expect(text.events.filter((e) => e.kind === 'prompt')).toHaveLength(0)
    const f = text.events.filter((e): e is AssistantFragment => e.kind === 'assistant')
    expect(f[0].toolCalls).toMatchObject([{ name: 'skill', skillName: 'copywriter' }])
  })

  it('subagent 的 session：標記為 sidechain，並以 session_id（父 session）歸屬', () => {
    const f = fragments(meta({ session_id: 'parent-1', source: { subagent: { other: 'guardian' } } }) + turn() + assistant('a') + tokens(usageOf(10, 0, 1), 11))
    expect(f[0]).toMatchObject({ sidechain: true, sessionId: 'parent-1' })
    expect(f[0].messageId.startsWith(RID)).toBe(true) // 訊息 id 以自己的 rollout id 為前綴，不會與父 session 的訊息撞號
  })

  it('emitFrom 之前的行只還原狀態，不輸出事件', () => {
    const head = meta() + turn('gpt-test-2') + assistant('舊的') + tokens(usageOf(10, 0, 1), 11)
    const all = head + assistant('新的') + tokens(usageOf(20, 0, 2), 33)
    const f = fragments(all, Buffer.byteLength(head))
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({ text: '新的', model: 'gpt-test-2', sessionId: RID, usage: { inputTokens: 20, outputTokens: 2 } })
  })

  it('專案分組鍵由 cwd 決定；沒有 cwd 時為 (unknown)', () => {
    expect(parse(meta() + turn()).groupKey).toBe('C--work-demo')
    expect(groupKeyOfCwd(undefined)).toBe('(unknown)')
  })

  it('損壞的行計為 invalid，不讓整個檔案失敗', () => {
    const r = parse(meta() + '{壞掉\n' + turn())
    expect(r.events.filter((e) => e.kind === 'invalid')).toHaveLength(1)
  })
})

// ---------- 掃描與寫入 ----------
const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_cdx_${suffix}`, user: `cm_cdx_app_${suffix}`, password: 'test-only-password' }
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

describe.skipIf(!available)('Codex 掃描與寫入（需要 PostgreSQL）', () => {
  let pool: pg.Pool
  let root: string
  let dir: string
  const q = async (sql: string) => (await pool.query(sql)).rows
  const roots = () => [{ adapter: codexAdapter, root: dir }]

  const session = () =>
    meta() + turn() + user('請統計用量') + assistant('好的') + call('shell_command', 'c1') + tokens(usageOf(1000, 400, 50), 1050) +
    assistant('完成') + tokens(usageOf(1100, 1000, 30), 2180)

  const write = (name: string, content: string) => {
    const d = join(dir, '2026', '03', '01')
    mkdirSync(d, { recursive: true })
    const p = join(d, name)
    writeFileSync(p, content)
    return p
  }

  beforeAll(async () => {
    await migrate(cfg)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
    root = mkdtempSync(join(tmpdir(), 'cm-cdx-'))
  })
  afterAll(async () => {
    await pool?.end()
    await adminSql('postgres', `DROP DATABASE IF EXISTS "${cfg.database}" WITH (FORCE)`)
    await adminSql('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
    rmSync(root, { recursive: true, force: true })
  })
  beforeEach(async () => {
    ord = 0
    dir = mkdtempSync(join(root, 'c-'))
    await adminSql(cfg.database, 'TRUNCATE tool_call, usage, message_part, message, session, project, scan_state, app_setting RESTART IDENTITY CASCADE')
  })

  it('匯入：來源為 codex，訊息、用量、工具、專案都寫入，且帶上身分', async () => {
    write(`rollout-2026-03-01T10-00-00-${RID}.jsonl`, session())
    const r = await runScan(pool, roots(), 'import')
    expect(r.filesFailed).toBe(0)
    expect(await q(`SELECT role, source, model FROM message ORDER BY role`)).toEqual([
      { role: 'assistant', source: 'codex', model: 'gpt-test-1' },
      { role: 'assistant', source: 'codex', model: 'gpt-test-1' },
      { role: 'user', source: 'codex', model: null }
    ])
    expect(await q(`SELECT input_tokens::int AS i, output_tokens::int AS o, cache_read_tokens::int AS cr FROM usage ORDER BY input_tokens`)).toEqual([
      { i: 100, o: 30, cr: 1000 },
      { i: 600, o: 50, cr: 400 }
    ])
    expect(await q(`SELECT name FROM tool_call`)).toEqual([{ name: 'shell_command' }])
    expect(await q(`SELECT folder_key, source FROM project`)).toEqual([{ folder_key: 'C--work-demo', source: 'codex' }])
    expect(await q(`SELECT source, hostname IS NOT NULL AS h, os_user IS NOT NULL AS u FROM session`)).toEqual([{ source: 'codex', h: true, u: true }])
    expect(await q(`SELECT source FROM scan_state`)).toEqual([{ source: 'codex' }])
  })

  it('重複匯入同一個檔案不會產生重複資料', async () => {
    write(`rollout-2026-03-01T10-00-00-${RID}.jsonl`, session())
    await runScan(pool, roots(), 'import')
    await runScan(pool, roots(), 'import')
    expect(await q(`SELECT count(*)::int AS n FROM message`)).toEqual([{ n: 3 }])
    expect(await q(`SELECT count(*)::int AS n FROM usage`)).toEqual([{ n: 2 }])
  })

  it('apply_patch 的檔案路徑寫入 tool_call.file_path；舊資料（file_path 為空）重新匯入時補上，已有值的不被覆蓋', async () => {
    const patch = '*** Begin Patch\n*** Update File: src/new.ts\n@@\n-a\n+b\n*** End Patch'
    const withPatch =
      meta() + turn() + user('改檔') + assistant('好') +
      line('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'p1', input: patch }) +
      call('shell_command', 'c1') + tokens(usageOf(10, 0, 1), 11)
    write(`rollout-2026-03-01T10-00-00-${RID}.jsonl`, withPatch)
    await runScan(pool, roots(), 'import')
    expect(await q(`SELECT name, file_path FROM tool_call ORDER BY name`)).toEqual([
      { name: 'apply_patch', file_path: 'src/new.ts' },
      { name: 'shell_command', file_path: null }
    ])
    // 模擬升級前匯入的舊資料：路徑為空 → 重新匯入後補上
    await adminSql(cfg.database, `UPDATE tool_call SET file_path = NULL`)
    await runScan(pool, roots(), 'import')
    expect(await q(`SELECT file_path FROM tool_call WHERE name = 'apply_patch'`)).toEqual([{ file_path: 'src/new.ts' }])
    // 已有值的不被覆蓋
    await adminSql(cfg.database, `UPDATE tool_call SET file_path = 'manual/keep.ts' WHERE name = 'apply_patch'`)
    await runScan(pool, roots(), 'import')
    expect(await q(`SELECT file_path FROM tool_call WHERE name = 'apply_patch'`)).toEqual([{ file_path: 'manual/keep.ts' }])
    expect(await q(`SELECT count(*)::int AS n FROM tool_call`)).toEqual([{ n: 2 }]) // 沒有重複列
  })

  it('指令類工具的動作分類寫入 tool_call.action_kind（只有分類，沒有指令）；舊資料重新匯入時補上', async () => {
    const text =
      meta() + turn() + user('跑測試') + assistant('好') +
      line('response_item', { type: 'function_call', name: 'shell_command', call_id: 't1', arguments: '{"command":"pytest -q"}' }) +
      line('response_item', { type: 'function_call', name: 'shell_command', call_id: 't2', arguments: '{"command":"git status"}' }) +
      tokens(usageOf(10, 0, 1), 11)
    write(`rollout-2026-03-01T10-00-00-${RID}.jsonl`, text)
    await runScan(pool, roots(), 'import')
    expect(await q(`SELECT tool_use_id, action_kind FROM tool_call ORDER BY tool_use_id`)).toEqual([
      { tool_use_id: `${RID}:t1`, action_kind: 'test' },
      { tool_use_id: `${RID}:t2`, action_kind: null }
    ])
    expect(JSON.stringify(await q(`SELECT * FROM tool_call`))).not.toContain('pytest') // 指令本身不保存
    await adminSql(cfg.database, `UPDATE tool_call SET action_kind = NULL`)
    await runScan(pool, roots(), 'import')
    expect(await q(`SELECT action_kind FROM tool_call WHERE tool_use_id = '${RID}:t1'`)).toEqual([{ action_kind: 'test' }])
    expect(await q(`SELECT count(*)::int AS n FROM tool_call`)).toEqual([{ n: 2 }])
  })

  it('.jsonl.zst 壓縮檔也能讀取', async () => {
    write(`rollout-2026-03-01T10-00-00-${RID}.jsonl.zst`, zstdCompressSync(Buffer.from(session())) as unknown as string)
    const r = await runScan(pool, roots(), 'import')
    expect(r.filesFailed).toBe(0)
    expect(await q(`SELECT count(*)::int AS n FROM message`)).toEqual([{ n: 3 }])
  })

  it('定時掃描：第一次只建立基準線；之後只記入新增的呼叫，檔尾未寫完的一行等下次', async () => {
    const p = write(`rollout-2026-03-01T10-00-00-${RID}.jsonl`, session())
    const first = await runScan(pool, roots(), 'incremental')
    expect(first.baseline).toBe(true)
    expect(first.filesBaselined).toBe(1)
    expect(await q(`SELECT count(*)::int AS n FROM message`)).toEqual([{ n: 0 }])

    const more = assistant('新的回覆') + tokens(usageOf(50, 0, 5), 2235)
    appendFileSync(p, more + '{"ordinal":999,"timesta') // 最後一行寫到一半
    const second = await runScan(pool, roots(), 'incremental')
    expect(second.baseline).toBe(false)
    expect(second.filesFailed).toBe(0)
    expect(await q(`SELECT count(*)::int AS n FROM message WHERE role = 'assistant'`)).toEqual([{ n: 1 }])
    expect(await q(`SELECT model FROM message`)).toEqual([{ model: 'gpt-test-1' }]) // 還原了 turn_context 的狀態

    appendFileSync(p, '"2026-03-01T10:00:00Z","type":"x","payload":{}}\n') // 補完最後一行
    const third = await runScan(pool, roots(), 'incremental')
    expect(third.filesFailed).toBe(0)
    expect(await q(`SELECT count(*)::int AS n FROM message`)).toEqual([{ n: 1 }])
  })

  it('各來源各自建立基準線：Claude 已完成基準線後，新加入的 Codex 仍只建立基準線', async () => {
    const claudeDir = mkdtempSync(join(root, 'cl-'))
    await runScan(pool, claudeDir, 'incremental') // Claude 基準線完成（空目錄）
    write(`rollout-2026-03-01T10-00-00-${RID}.jsonl`, session())
    const r = await runScan(pool, [{ adapter: codexAdapter, root: dir }], 'incremental')
    expect(r.baseline).toBe(true)
    expect(await q(`SELECT count(*)::int AS n FROM message`)).toEqual([{ n: 0 }])
  })

  it('手動匯入可只指定部分來源（sources）', async () => {
    const claudeDir = mkdtempSync(join(root, 'cl2-'))
    mkdirSync(join(claudeDir, 'proj'), { recursive: true })
    writeFileSync(join(claudeDir, 'proj', 's.jsonl'), JSON.stringify({ type: 'user', sessionId: 'c1', uuid: 'cu1', timestamp: '2026-03-01T09:00:00.000Z', cwd: 'C:\\w', isSidechain: false, message: { role: 'user', content: 'hi' } }) + '\n')
    write(`rollout-2026-03-01T10-00-00-${RID}.jsonl`, session())
    const both = [{ adapter: claudeAdapter, root: claudeDir }, { adapter: codexAdapter, root: dir }]
    const onlyCodex = await runScan(pool, both, 'import', { sources: ['codex'] })
    expect(onlyCodex.filesTotal).toBe(1)
    expect(await q(`SELECT DISTINCT source FROM message ORDER BY source`)).toEqual([{ source: 'codex' }])
    await runScan(pool, both, 'import') // 不指定＝全部來源
    expect(await q(`SELECT DISTINCT source FROM message ORDER BY source`)).toEqual([{ source: 'claude-code' }, { source: 'codex' }])
  })

  it('目錄不存在時不報錯', async () => {
    const r = await runScan(pool, [{ adapter: codexAdapter, root: join(dir, '不存在') }], 'incremental')
    expect(r.filesTotal).toBe(0)
    expect(r.filesFailed).toBe(0)
  })
})

describe('Codex 標題與斜線指令', () => {
  const withTitles = (text: string, titles: Record<string, string>) =>
    parseCodexFile(
      Buffer.from(text),
      { filePath: 'x', groupKey: '', subagent: false, size: 0, mtimeMs: 0, sessionTitles: new Map(Object.entries(titles)) },
      0
    ).events

  it('session_index 有該 session 時，附上 title 事件（origin = ai）', () => {
    const ev = withTitles(meta() + turn() + user('你好') + assistant('嗨') + tokens(usageOf(10, 0, 5), 15), { [RID]: '整理用量報表' })
    const t = ev.filter((e): e is TitleEvent => e.kind === 'title')
    expect(t).toEqual([{ kind: 'title', sessionId: RID, title: '整理用量報表', origin: 'ai' }])
  })

  it('索引沒有該 session、或沒提供索引時，不產生 title 事件', () => {
    expect(withTitles(meta() + user('你好'), { other: 'x' }).some((e) => e.kind === 'title')).toBe(false)
    expect(parse(meta() + user('你好')).events.some((e) => e.kind === 'title')).toBe(false)
  })

  it('本次沒有輸出任何提問或回應時，不附 title（避免沒有時間範圍的 session）', () => {
    expect(withTitles(meta() + turn(), { [RID]: '標題' }).some((e) => e.kind === 'title')).toBe(false)
  })

  it('readCodexTitles：同 id 以最後一筆為準，壞行、空名稱與不存在的檔案都略過', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-idx-'))
    try {
      const f = join(dir, 'session_index.jsonl')
      writeFileSync(
        f,
        [
          JSON.stringify({ id: 'a', thread_name: '舊名稱', updated_at: '2026-03-01T00:00:00Z' }),
          'not json',
          JSON.stringify({ id: 'a', thread_name: '新名稱', updated_at: '2026-03-02T00:00:00Z' }),
          JSON.stringify({ id: 'b', thread_name: '   ' }),
          JSON.stringify({ thread_name: '沒有 id' })
        ].join('\n') + '\n'
      )
      expect([...(await readCodexTitles(f))]).toEqual([['a', '新名稱']])
      expect((await readCodexTitles(join(dir, 'missing.jsonl'))).size).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('discover 會把同層上一層的 session_index.jsonl 標題交給每個 rollout 檔', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-disc-'))
    try {
      const sessions = join(dir, 'sessions', '2026', '03', '01')
      mkdirSync(sessions, { recursive: true })
      writeFileSync(join(sessions, 'rollout-a.jsonl'), meta())
      writeFileSync(join(dir, 'session_index.jsonl'), JSON.stringify({ id: RID, thread_name: '我的標題' }) + '\n')
      const files = await codexAdapter.discover(join(dir, 'sessions'))
      expect(files).toHaveLength(1)
      expect(files[0].sessionTitles?.get(RID)).toBe('我的標題')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('斜線指令：只取提問開頭、名稱後為空白或結尾；路徑與一般句子不算', () => {
    expect(slashCommandOf('/ppt-generator 做簡報')).toBe('ppt-generator')
    expect(slashCommandOf('  /review')).toBe('review')
    expect(slashCommandOf('/prompts:my-cmd arg')).toBe('prompts:my-cmd')
    expect(slashCommandOf('/usr/bin 是什麼')).toBeUndefined()
    expect(slashCommandOf('C:\a /b')).toBeUndefined()
    expect(slashCommandOf('請執行 /review')).toBeUndefined()
    expect(slashCommandOf('/')).toBeUndefined()
  })

  it('提問事件帶有 command', () => {
    const p = prompts(meta() + turn() + user('/ppt-generator 做簡報') + user('一般提問'))
    expect(p.map((x) => x.command)).toEqual(['ppt-generator', undefined])
  })
})
