import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectSourceGapInputs, evaluateSourceGaps, STALE_DAYS, type SourceGapInputs } from '../src/main/diagnostics/source-gaps'

const base: SourceGapInputs = {
  geminiCliPresent: false, geminiCliIdleDays: null, geminiCliTelemetry: 'unknown',
  antigravityPresent: false, codexDirPresent: true, codexRolloutFiles: 5
}
const codes = (i: Partial<SourceGapInputs>) => evaluateSourceGaps({ ...base, ...i }).map((g) => g.code)

describe('evaluateSourceGaps', () => {
  it('一切正常時沒有缺口', () => {
    expect(codes({})).toEqual([])
  })

  it('Antigravity 存在：model／token 與桌面程式、CLI 標示未驗證', () => {
    const g = evaluateSourceGaps({ ...base, antigravityPresent: true })
    expect(g.map((x) => x.code)).toEqual(['antigravity_unverified'])
    expect(g[0]).toMatchObject({ source: 'antigravity' })
    expect(g[0].message).toContain('未驗證')
    expect(g[0].level).toBe('info')
  })

  it('Gemini CLI：太久沒有紀錄、未啟用 telemetry 各自提示；telemetry 已啟用則不再提示該項', () => {
    expect(codes({ geminiCliPresent: true, geminiCliIdleDays: STALE_DAYS + 1, geminiCliTelemetry: false }))
      .toEqual(['gemini_cli_stale', 'gemini_cli_no_telemetry'])
    expect(codes({ geminiCliPresent: true, geminiCliIdleDays: 3, geminiCliTelemetry: false })).toEqual(['gemini_cli_no_telemetry'])
    expect(codes({ geminiCliPresent: true, geminiCliIdleDays: 3, geminiCliTelemetry: true })).toEqual([])
    expect(codes({ geminiCliPresent: true, geminiCliIdleDays: null, geminiCliTelemetry: true })).toEqual(['gemini_cli_stale'])
    expect(codes({ geminiCliPresent: false, geminiCliIdleDays: null })).toEqual([]) // 沒裝 Gemini CLI 不提示
  })

  it('telemetry 的說明必須誠實：尚未解析、不會立即補資料、含 Prompt 的隱私提醒', () => {
    const g = evaluateSourceGaps({ ...base, geminiCliPresent: true, geminiCliIdleDays: 1 }).find((x) => x.code === 'gemini_cli_no_telemetry')!
    expect(g.howTo).toContain('尚未解析')
    expect(g.howTo).toContain('不會立即補上資料')
    expect(g.howTo).toContain('Prompt')
  })

  it('Codex：找不到資料夾為 attention；有資料夾但沒檔案為 info', () => {
    const missing = evaluateSourceGaps({ ...base, codexDirPresent: false, codexRolloutFiles: 0 })
    expect(missing.map((g) => [g.code, g.level])).toEqual([['codex_dir_missing', 'attention']])
    expect(codes({ codexDirPresent: true, codexRolloutFiles: 0 })).toEqual(['codex_no_rollout'])
  })
})

describe('collectSourceGapInputs（以暫存目錄模擬 home）', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
  const home = () => {
    const d = mkdtempSync(join(tmpdir(), 'gaps-'))
    dirs.push(d)
    return d
  }

  it('什麼都沒有：全部視為不存在', async () => {
    const h = home()
    expect(await collectSourceGapInputs({ home: h })).toEqual({
      geminiCliPresent: false, geminiCliIdleDays: null, geminiCliTelemetry: 'unknown', antigravityPresent: false, codexDirPresent: false, codexRolloutFiles: 0
    })
  })

  it('讀得出 Gemini CLI 最後活動天數、telemetry 開關、Antigravity 與 Codex 檔案數；只讀 telemetry.enabled', async () => {
    const h = home()
    const now = Date.parse('2026-11-05T00:00:00Z')
    const chats = join(h, '.gemini', 'tmp', 'proj', 'chats')
    mkdirSync(chats, { recursive: true })
    const f = join(chats, 'session-1.jsonl')
    writeFileSync(f, '{}\n')
    const t = new Date(now - 40 * 86_400_000)
    utimesSync(f, t, t)
    mkdirSync(join(h, '.gemini', 'antigravity-ide'), { recursive: true })
    writeFileSync(join(h, '.gemini', 'settings.json'), JSON.stringify({ telemetry: { enabled: true }, apiKey: 'should-never-be-kept' }))
    const day = join(h, '.codex', 'sessions', '2026', '11', '04')
    mkdirSync(day, { recursive: true })
    writeFileSync(join(day, 'rollout-a.jsonl'), '')
    writeFileSync(join(day, 'rollout-b.jsonl.zst'), '')
    writeFileSync(join(day, 'other.txt'), '')
    const i = await collectSourceGapInputs({ home: h, now })
    expect(i).toEqual({
      geminiCliPresent: true, geminiCliIdleDays: 40, geminiCliTelemetry: true, antigravityPresent: true, codexDirPresent: true, codexRolloutFiles: 2
    })
    expect(JSON.stringify(i)).not.toContain('should-never-be-kept')
  })

  it('settings.json 壞掉或沒有 telemetry 區塊：壞掉視為 unknown，沒區塊視為未啟用', async () => {
    const h = home()
    mkdirSync(join(h, '.gemini', 'tmp'), { recursive: true })
    writeFileSync(join(h, '.gemini', 'settings.json'), '{壞掉')
    expect((await collectSourceGapInputs({ home: h })).geminiCliTelemetry).toBe('unknown')
    writeFileSync(join(h, '.gemini', 'settings.json'), JSON.stringify({ theme: 'x' }))
    expect((await collectSourceGapInputs({ home: h })).geminiCliTelemetry).toBe(false)
  })
})
