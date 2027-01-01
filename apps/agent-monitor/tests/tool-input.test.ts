import pg from 'pg'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type DbConfig } from '../src/main/config'
import { migrate } from '../src/main/db/migrate'
import { getIdentity, personalScope } from '../src/main/identity'
import { transferHistory } from '../src/main/migration/transfer'
import { parseLine, type AssistantFragment, type ParsedLine } from '../src/main/parser/transcript'
import { TOOL_INPUT_LIMIT, toolInputText } from '../src/main/privacy/tool-input'
import { runScan } from '../src/main/scan/scanner'
import { parseAntigravityFile } from '../src/main/sources/antigravity'
import { claudeAdapter } from '../src/main/sources/claude'
import { parseCodexFile } from '../src/main/sources/codex'
import { parseGeminiFile } from '../src/main/sources/gemini'
import { step } from './fixtures/antigravity-sample'

// 全部為假資料
const cmd = (command: string) => toolInputText('Bash', { command })!

describe('指令與參數的處理', () => {
  it('遮罩密碼、Token、身分證字號與常見的命令列帶密寫法', () => {
    const out = [
      cmd('export DB_PASSWORD=Sup3rS3cret! && echo A123456789'),
      cmd('tool --password hunter22 --token=abcDEF123456'),
      cmd('curl -u alice:p4ssw0rdX https://example.test'),
      cmd('curl -H "Authorization: Bearer abcdefghijklmnop123456" https://x.test'),
      cmd('git clone https://bob:topsecret9@git.example.test/r.git'),
      toolInputText('call_api', { api_key: 'zzzz-real-value', note: 'sk-abcdefghijklmnopqrstuvwx' })!
    ].join('\n')
    for (const secret of ['Sup3rS3cret', 'A123456789', 'hunter22', 'abcDEF123456', 'p4ssw0rdX', 'abcdefghijklmnop123456', 'topsecret9', 'zzzz-real-value', 'sk-abcdefgh']) {
      expect(out).not.toContain(secret)
    }
    expect(out).toContain('已遮罩')
    expect(cmd('pnpm test')).toBe('pnpm test')
  })

  it('寫入類工具只留路徑', () => {
    const cases: [string, unknown][] = [
      ['Write', { file_path: 'C:\\w\\a.ts', content: 'SECRET-BODY' }],
      ['Edit', { file_path: 'C:\\w\\a.ts', old_string: 'SECRET-BODY', new_string: 'SECRET-BODY' }],
      ['MultiEdit', { file_path: 'C:\\w\\a.ts', edits: [{ new_string: 'SECRET-BODY' }] }],
      ['write_to_file', { TargetFile: 'C:\\w\\a.ts', CodeContent: 'SECRET-BODY', Description: 'SECRET-BODY' }],
      ['replace_file_content', { TargetFile: 'C:\\w\\a.ts', TargetContent: 'SECRET-BODY', ReplacementContent: 'SECRET-BODY' }],
      ['edit_file', { Path: 'C:\\w\\a.ts', Target: 'SECRET-BODY', Replacement: 'SECRET-BODY' }],
      ['write_file', JSON.stringify({ path: 'C:\\w\\a.ts', content: 'SECRET-BODY' })]
    ]
    for (const [name, args] of cases) {
      const out = toolInputText(name, args)!
      expect(out, name).toContain('a.ts')
      expect(out, name).not.toContain('SECRET-BODY')
    }
    expect(toolInputText('write_stdin', { chars: 'SECRET-BODY' })).toBeUndefined()
    // 檔案內容本身含 patch 標記時，仍保留路徑、不留內容
    const doc = toolInputText('Write', { file_path: 'C:\\w\\doc.md', content: '*** Begin Patch\nSECRET-BODY' })!
    expect(doc).toContain('doc.md')
    expect(doc).not.toContain('SECRET-BODY')
  })

  it('apply_patch、heredoc、here-string 的內容一併移除', () => {
    const patch = '*** Begin Patch\n*** Update File: src/a.ts\n+SECRET-BODY\n*** End Patch'
    for (const out of [
      toolInputText('apply_patch', patch)!,
      toolInputText('exec', `await tools.apply_patch(${JSON.stringify(patch)})`)!,
      toolInputText('shell_command', JSON.stringify({ command: `apply_patch <<'EOF'\n${patch}\nEOF` }))!
    ]) {
      expect(out).toContain('src/a.ts')
      expect(out).not.toContain('SECRET-BODY')
    }
    const heredoc = cmd("cat > a.txt <<'EOF'\nSECRET-BODY\nEOF\nls")
    expect(heredoc).toContain('cat > a.txt')
    expect(heredoc).toContain('ls')
    expect(heredoc).not.toContain('SECRET-BODY')
    expect(cmd('cat <<EOF > x\nSECRET-BODY')).not.toContain('SECRET-BODY')
    expect(toolInputText('PowerShell', { command: "$x = @'\nSECRET-BODY\n'@\nSet-Content a $x" })).not.toContain('SECRET-BODY')
    expect(toolInputText('mcp__x__upload', { name: 'f', content: 'SECRET-BODY' })).not.toContain('SECRET-BODY')
  })

  it('瀏覽器類工具不存輸入；空參數不存；超過上限截斷', () => {
    expect(toolInputText('browser_navigate', { url: 'https://example.test/?q=1' })).toBeUndefined()
    expect(toolInputText('mcp__claude-in-chrome__form_input', { value: 'x' })).toBeUndefined()
    expect(toolInputText('call_mcp_tool', { ServerName: 'playwright', ToolName: 'fill', Arguments: { text: 'x' } })).toBeUndefined()
    expect(toolInputText('list_dir', {})).toBeUndefined()
    expect(toolInputText('x', undefined)).toBeUndefined()
    const long = cmd('echo ' + '中😀'.repeat(3000))
    expect(Array.from(long).length).toBe(TOOL_INPUT_LIMIT)
  })

  it('各來源解析器帶出工具參數；來源沒有提供時沒有', () => {
    const tools = (events: ParsedLine[]) => events.filter((e): e is AssistantFragment => e.kind === 'assistant').flatMap((e) => e.toolCalls)
    const ts = '2026-03-01T10:00:00.000Z'
    const claude = parseLine(JSON.stringify({ type: 'assistant', sessionId: 's', uuid: 'u', timestamp: ts, message: { id: 'm', role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }] } }))
    expect(tools([claude])[0].input).toEqual({ command: 'ls' })
    const L = (type: string, payload: object, n: number) => JSON.stringify({ ordinal: n, timestamp: ts, type, payload }) + '\n'
    const codex = parseCodexFile(Buffer.from(L('session_meta', { id: 'r', cwd: 'C:/w' }, 0) +
      L('response_item', { type: 'function_call', name: 'shell_command', call_id: 'c', arguments: '{"command":"ls"}' }, 1) +
      L('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 1 }, total_token_usage: { total_tokens: 1 } } }, 2)),
      { filePath: 'x', groupKey: '', subagent: false, size: 0, mtimeMs: 0 }, 0)
    expect(tools(codex.events)[0].input).toBe('{"command":"ls"}')
    const gemini = parseGeminiFile(Buffer.from(JSON.stringify({ id: 'g', type: 'gemini', timestamp: ts, content: '', toolCalls: [{ id: '1', name: 'run_shell_command', args: { command: 'ls' } }, { id: '2', name: 'x' }] }) + '\n'),
      { filePath: 'session-x.jsonl', groupKey: '', subagent: false, size: 0, mtimeMs: 0 }, 0)
    expect(tools(gemini.events).map((t) => t.input)).toEqual([{ command: 'ls' }, undefined])
    const ag = parseAntigravityFile(Buffer.from(step(1, 'PLANNER_RESPONSE', { tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls' } }] })),
      { filePath: 'C:\\a\\brain\\c\\.system_generated\\logs\\transcript_full.jsonl', groupKey: '', subagent: false, size: 0, mtimeMs: 0 })
    expect(tools(ag.events)[0].input).toEqual({ CommandLine: 'ls' })
  })
})

const suffix = randomBytes(4).toString('hex')
const cfg: DbConfig = { ...DEFAULT_CONFIG.database, database: `cm_ti_${suffix}`, user: `cm_ti_app_${suffix}`, password: 'test-only-password' }
const target: DbConfig = { ...cfg, database: `cm_ti2_${suffix}` }
const admin = (database: string) => new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.adminUser, password: cfg.adminPassword, database, connectionTimeoutMillis: 2000 })
async function probe(): Promise<boolean> {
  const c = admin('postgres')
  try { await c.connect(); await c.end(); return true } catch { return false }
}
const available = await probe()
async function adminSql(db: string, sql: string) {
  const c = admin(db)
  await c.connect()
  try { return (await c.query(sql)).rows } finally { await c.end() }
}

describe.skipIf(!available)('指令與參數的寫入範圍（需要 PostgreSQL）', () => {
  let pool: pg.Pool
  let base: string
  let dir: string
  const q = async (sql: string) => (await pool.query(sql)).rows
  const details = () => q('SELECT tool_use_id, input_text FROM tool_call ORDER BY 1')
  const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
  const line = (id: string, ts: string, command: string) =>
    JSON.stringify({ type: 'assistant', sessionId: 's1', uuid: `u-${id}`, timestamp: ts, cwd: 'C:\\w', message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } }) + '\n'
  const scan = () => runScan(pool, [{ adapter: claudeAdapter, root: dir }], 'import', { mask: false })
  const enableAt = (iso: string) => pool.query(`INSERT INTO app_setting (scope, key, value) VALUES ($1, 'detail.enabledAt', to_jsonb($2::text))`, [personalScope(), iso])

  beforeAll(async () => {
    await migrate(cfg)
    await migrate(target)
    pool = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database })
    base = mkdtempSync(join(tmpdir(), 'cm-ti-'))
  })
  afterAll(async () => {
    await pool?.end()
    for (const d of [cfg.database, target.database]) await adminSql('postgres', `DROP DATABASE IF EXISTS "${d}" WITH (FORCE)`)
    await adminSql('postgres', `DROP ROLE IF EXISTS "${cfg.user}"`)
    rmSync(base, { recursive: true, force: true })
  })
  beforeEach(async () => {
    dir = mkdtempSync(join(base, 'p-'))
    mkdirSync(join(dir, 'proj'))
    await adminSql(cfg.database, 'TRUNCATE tool_call, usage, message_part, message, session, project, scan_state, app_setting RESTART IDENTITY CASCADE; UPDATE retention_setting SET detail_days = 180')
  })

  it('不回補：啟用時間點之前的工具呼叫沒有指令；本機資料庫也遮罩；重新匯入不回補', async () => {
    writeFileSync(join(dir, 'proj', 's1.jsonl'), line('old', days(2), 'echo old') + line('new', new Date(Date.now() + 60_000).toISOString(), 'x --password hunter22'))
    await scan()
    await scan()
    expect(await details()).toEqual([{ tool_use_id: 'new', input_text: 'x --password [已遮罩:金鑰]' }, { tool_use_id: 'old', input_text: null }])
    expect(getIdentity().osUser).toBeTruthy()
  })

  it('超過保存期限：掃描時清除，且重新匯入不會寫回；分類保留', async () => {
    await enableAt(days(400))
    writeFileSync(join(dir, 'proj', 's1.jsonl'), line('a', days(100), 'pytest -q') + line('b', days(200), 'pytest -x'))
    await scan()
    expect((await details()).map((x) => x.input_text)).toEqual(['pytest -q', null])
    await adminSql(cfg.database, 'UPDATE retention_setting SET detail_days = 30')
    await scan()
    expect((await details()).map((x) => x.input_text)).toEqual([null, null])
    expect(await q(`SELECT count(*)::int AS n FROM tool_call WHERE action_kind = 'test'`)).toEqual([{ n: 2 }])
  })

  it('歷史遷移帶走指令、分類與子對話欄位，且不帶超過目標保存期限的指令', async () => {
    await enableAt(days(400))
    writeFileSync(join(dir, 'proj', 's1.jsonl'), line('a', days(10), 'pytest -q') + line('b', days(100), 'pytest -x'))
    await scan()
    await pool.query(`UPDATE session SET is_subagent = true, parent_session_id = 'p0', agent_name = 'research'`)
    await adminSql(target.database, 'UPDATE retention_setting SET detail_days = 30')
    const to = new pg.Pool({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: target.database })
    await adminSql('postgres', `GRANT CONNECT ON DATABASE "${target.database}" TO "${cfg.user}"`)
    try {
      await transferHistory({ source: pool, target: to })
      expect((await to.query('SELECT tool_use_id, input_text, action_kind FROM tool_call ORDER BY 1')).rows).toEqual([
        { tool_use_id: 'a', input_text: 'pytest -q', action_kind: 'test' },
        { tool_use_id: 'b', input_text: null, action_kind: 'test' }
      ])
      expect((await to.query('SELECT is_subagent, parent_session_id, agent_name FROM session')).rows).toEqual([{ is_subagent: true, parent_session_id: 'p0', agent_name: 'research' }])
    } finally {
      await to.end()
    }
  })
})
