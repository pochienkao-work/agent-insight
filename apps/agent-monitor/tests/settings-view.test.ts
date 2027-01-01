// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsView from '../src/renderer/views/SettingsView.vue'
import type { ScanStatus } from '../src/shared/scan'
import type { ConnectionView, SettingsView as SettingsData, TransferStatus } from '../src/shared/settings'

const ok = <T,>(data: T) => ({ ok: true as const, data })
const fail = (code: string, message: string) => ({ ok: false as const, error: { code, message } })

const price = (id: number, model: string, input: number, from = '1970-01-01T00:00:00.000Z') => ({
  id, model, inputPerMtok: input, outputPerMtok: 5, cacheWritePerMtok: 1, cacheReadPerMtok: 0.1,
  effectiveFrom: from, createdAt: from
})

const settings = (): SettingsData => ({
  scanIntervalMinutes: 10,
  intervalSource: 'config',
  minIntervalMinutes: 1,
  maxIntervalMinutes: 1440,
  configPath: 'C:\\cfg\\config.json',
  configSource: 'file',
  projectsDir: 'C:\\Users\\demo\\.claude\\projects',
  prices: [
    { model: 'model-a', current: price(1, 'model-a', 3), history: [price(2, 'model-a', 4, '2026-03-10T00:00:00.000Z'), price(1, 'model-a', 3)], hasUsage: true },
    { model: 'model-b', current: null, history: [], hasUsage: true }
  ]
})

const localConn = (): ConnectionView => ({
  host: '127.0.0.1', port: 5433, database: 'agent_monitor', user: 'cm_app', hasPassword: true,
  migrate: 'auto', migrateExplicit: false, mode: 'local', maskingActive: false, configPath: 'C:\\cfg\\config.json', previousLocal: null
})
const sharedConn = (): ConnectionView => ({
  ...localConn(), host: 'db.company.internal', port: 5432, mode: 'shared', maskingActive: true, migrate: 'never',
  previousLocal: { host: '127.0.0.1', port: 5433, database: 'agent_monitor' }
})
const noTransfer = (): TransferStatus => ({ state: 'idle', sessionsTotal: 0, sessionsDone: 0, messagesCopied: 0, startedAt: null, finishedAt: null, error: null, source: null })

const idle: ScanStatus = { running: false, mode: null, progress: null, lastSummary: null, lastError: null, baselineDoneAt: '2026-03-01T00:00:00.000Z' }

let api: Record<string, any>
let scanFinished: ((r: any) => void) | undefined
let transferProgress: ((s: TransferStatus) => void) | undefined

beforeEach(() => {
  scanFinished = undefined
  api = {
    getSettings: vi.fn().mockResolvedValue(ok(settings())),
    getScanStatus: vi.fn().mockResolvedValue(ok(idle)),
    setScanInterval: vi.fn().mockResolvedValue(ok(30)),
    savePrice: vi.fn().mockResolvedValue(ok(price(3, 'model-b', 1))),
    changeAdminPassword: vi.fn().mockResolvedValue(ok(null)),
    startImport: vi.fn().mockResolvedValue(ok(null)),
    getConnection: vi.fn().mockResolvedValue(ok(localConn())),
    testConnection: vi.fn().mockResolvedValue(ok({ ok: true, mode: 'shared', schema: 'ok', message: '連線成功，資料庫版本一致。' })),
    saveConnection: vi.fn().mockResolvedValue(ok(sharedConn())),
    getTransferStatus: vi.fn().mockResolvedValue(ok(noTransfer())),
    getSourceGaps: vi.fn().mockResolvedValue(ok([])),
    startTransfer: vi.fn().mockResolvedValue(ok(null)),
    onTransferProgress: vi.fn((cb) => {
      transferProgress = cb
      return () => {}
    }),
    onDbState: vi.fn(() => () => {}),
    onScanProgress: vi.fn(() => () => {}),
    onScanFinished: vi.fn((cb) => {
      scanFinished = cb
      return () => {}
    })
  }
  ;(globalThis as any).window.api = api
})

const mountView = async () => {
  const w = mount(SettingsView)
  await flushPromises()
  return w
}

describe('設定畫面', () => {
  it('顯示掃描間隔、設定檔位置與各模型單價；未設定單價的模型有警告', async () => {
    const w = await mountView()
    expect((w.get('[data-testid=interval-input]').element as HTMLInputElement).value).toBe('10')
    expect(w.text()).toContain('C:\\cfg\\config.json')
    expect(w.get('[data-testid=price-row-model-a]').text()).toContain('model-a')
    expect(w.get('[data-testid=unpriced-warning]').text()).toContain('model-b')
    expect(w.get('[data-testid=price-row-model-b]').text()).toContain('未設定')
  })

  it('儲存掃描間隔：呼叫 API 並顯示成功訊息', async () => {
    const w = await mountView()
    await w.get('[data-testid=interval-input]').setValue(30)
    await w.get('[data-testid=interval-save]').trigger('click')
    await flushPromises()
    expect(api.setScanInterval).toHaveBeenCalledWith(30)
    expect(w.get('[data-testid=interval-msg]').text()).toContain('30 分鐘')
  })

  it('掃描間隔驗證失敗時顯示錯誤訊息', async () => {
    api.setScanInterval.mockResolvedValue(fail('VALIDATION', '掃描間隔必須是 1 到 1440 之間的整數（分鐘）'))
    const w = await mountView()
    await w.get('[data-testid=interval-input]').setValue(0)
    await w.get('[data-testid=interval-save]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid=interval-msg]').classes()).toContain('error')
    expect(w.get('[data-testid=interval-msg]').text()).toContain('1 到 1440')
  })

  it('儲存單價：把輸入的字串轉成數字送出，並說明歷史資料仍以舊價計算', async () => {
    const w = await mountView()
    const row = w.get('[data-testid=price-row-model-b]')
    const inputs = row.findAll('input')
    await inputs[0].setValue('2.5')
    await inputs[1].setValue('12')
    await inputs[2].setValue('3')
    await inputs[3].setValue('0.25')
    await w.get('[data-testid=price-save-model-b]').trigger('click')
    await flushPromises()
    expect(api.savePrice).toHaveBeenCalledWith({
      model: 'model-b', inputPerMtok: 2.5, outputPerMtok: 12, cacheWritePerMtok: 3, cacheReadPerMtok: 0.25
    })
    expect(w.get('[data-testid=price-msg]').text()).toContain('歷史資料仍以當時的單價計算')
  })

  it('單價有空白欄位時送出 NaN，由後端驗證並回報錯誤', async () => {
    api.savePrice.mockResolvedValue(fail('VALIDATION', '輸入單價必須是 0 到 1,000,000 之間的數字'))
    const w = await mountView()
    await w.get('[data-testid=price-save-model-b]').trigger('click')
    await flushPromises()
    expect(Number.isNaN(api.savePrice.mock.calls[0][0].inputPerMtok)).toBe(true)
    expect(w.get('[data-testid=price-msg]').classes()).toContain('error')
  })

  it('匯入需要先確認，確認後才呼叫 API；首次啟動不會自動匯入', async () => {
    const w = await mountView()
    expect(api.startImport).not.toHaveBeenCalled()
    expect(w.text()).toContain('不會')
    await w.get('[data-testid=import-start]').trigger('click')
    expect(w.find('[data-testid=import-confirm]').exists()).toBe(true)
    expect(api.startImport).not.toHaveBeenCalled()
    await w.get('[data-testid=import-confirm-yes]').trigger('click')
    await flushPromises()
    expect(api.startImport).toHaveBeenCalledTimes(1)
  })

  it('匯入完成後顯示成功與失敗筆數', async () => {
    const w = await mountView()
    scanFinished!({
      summary: {
        mode: 'import', baseline: false, filesTotal: 12, filesWithNewData: 10, filesUnchanged: 0, filesBaselined: 0,
        filesFailed: 2, errors: [{ file: 'C:\\x\\a.jsonl', message: '無法讀取' }],
        stats: { assistantFragments: 100, messagesNew: 60, promptsNew: 20, usageNew: 40, toolCallsNew: 5, partsNew: 80, invalidLines: 3, ignoredLines: 9 },
        startedAt: '2026-03-01T00:00:00.000Z', durationMs: 2500
      }
    })
    await flushPromises()
    const t = w.get('[data-testid=import-result]').text()
    expect(t).toContain('新增 60 則訊息')
    expect(t).toContain('成功 10 個')
    expect(t).toContain('失敗 2 個')
    expect(t).toContain('3 行')
    expect(t).toContain('無法讀取')
  })

  it('掃描進行中時匯入按鈕停用；匯入被拒絕時顯示原因', async () => {
    api.getScanStatus.mockResolvedValue(ok({ ...idle, running: true, mode: 'incremental' }))
    const w = await mountView()
    expect((w.get('[data-testid=import-start]').element as HTMLButtonElement).disabled).toBe(true)

    api.getScanStatus.mockResolvedValue(ok(idle))
    api.startImport.mockResolvedValue(fail('BUSY', '掃描進行中，請稍後再試'))
    const w2 = await mountView()
    await w2.get('[data-testid=import-start]').trigger('click')
    await w2.get('[data-testid=import-confirm-yes]').trigger('click')
    await flushPromises()
    expect(w2.get('[data-testid=import-error]').text()).toContain('掃描進行中')
  })

  it('資料庫尚未就緒時顯示提示而不是壞掉', async () => {
    api.getSettings.mockResolvedValue(fail('DB_NOT_READY', '資料庫尚未就緒'))
    const w = await mountView()
    expect(w.get('[data-testid=load-error]').text()).toContain('資料庫尚未就緒')
  })
})

describe('資料庫連線設定（FR-12）', () => {
  it('顯示目前連線與本機／共用模式；密碼欄位不顯示密碼，留白代表不變更', async () => {
    const w = await mountView()
    expect(w.get('[data-testid=conn-mode]').text()).toBe('本機資料庫')
    expect((w.get('[data-testid=conn-host]').element as HTMLInputElement).value).toBe('127.0.0.1')
    expect((w.get('[data-testid=conn-port]').element as HTMLInputElement).value).toBe('5433')
    const pw = w.get('[data-testid=conn-password]').element as HTMLInputElement
    expect(pw.value).toBe('')
    expect(pw.placeholder).toContain('不變更')
    expect(w.find('[data-testid=transfer-card]').exists()).toBe(false) // 本機模式沒有遷移
  })

  it('資料庫尚未就緒時，連線設定仍可顯示與修改', async () => {
    api.getSettings.mockResolvedValue(fail('DB_NOT_READY', '資料庫尚未就緒'))
    const w = await mountView()
    expect(w.get('[data-testid=load-error]').text()).toContain('資料庫尚未就緒')
    expect(w.find('[data-testid=connection-card]').exists()).toBe(true)
  })

  it('測試連線：送出目前表單內容並顯示結果，不會儲存', async () => {
    const w = await mountView()
    await w.get('[data-testid=conn-host]').setValue('db.company.internal')
    await w.get('[data-testid=conn-port]').setValue(5432)
    await w.get('[data-testid=conn-password]').setValue('pw-1')
    await w.get('[data-testid=conn-test]').trigger('click')
    await flushPromises()
    expect(api.testConnection).toHaveBeenCalledWith({ host: 'db.company.internal', port: 5432, database: 'agent_monitor', user: 'cm_app', password: 'pw-1' })
    expect(api.saveConnection).not.toHaveBeenCalled()
    expect(w.get('[data-testid=conn-test-result]').text()).toContain('連線成功')
  })

  it('儲存並重新連線：從本機切到共用庫時提示遷移，並出現遷移卡片；密碼欄位被清空', async () => {
    const w = await mountView()
    await w.get('[data-testid=conn-host]').setValue('db.company.internal')
    await w.get('[data-testid=conn-password]').setValue('pw-1')
    await w.get('[data-testid=conn-save]').trigger('click')
    await flushPromises()
    expect(api.saveConnection).toHaveBeenCalledTimes(1)
    expect(w.get('[data-testid=conn-msg]').text()).toContain('遷移歷史資料')
    expect(w.get('[data-testid=conn-mode]').text()).toBe('共用資料庫')
    expect((w.get('[data-testid=conn-password]').element as HTMLInputElement).value).toBe('')
    expect(w.find('[data-testid=transfer-card]').exists()).toBe(true)
  })

  it('輸入不合法時顯示後端的驗證訊息', async () => {
    api.saveConnection.mockResolvedValue(fail('VALIDATION', '連接埠必須是 1 到 65535 的整數'))
    const w = await mountView()
    await w.get('[data-testid=conn-save]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid=conn-msg]').classes()).toContain('error')
    expect(w.get('[data-testid=conn-msg]').text()).toContain('1 到 65535')
  })
})

describe('歷史遷移（FR-15）', () => {
  beforeEach(() => {
    api.getConnection.mockResolvedValue(ok(sharedConn()))
  })

  it('共用庫且記得原本的本機連線時顯示遷移卡片，說明先遮罩；需要先確認才呼叫 API', async () => {
    const w = await mountView()
    const card = w.get('[data-testid=transfer-card]')
    expect(card.text()).toContain('127.0.0.1:5433')
    expect(card.text()).toContain('先遮罩')
    await w.get('[data-testid=transfer-start]').trigger('click')
    expect(api.startTransfer).not.toHaveBeenCalled()
    await w.get('[data-testid=transfer-confirm-yes]').trigger('click')
    await flushPromises()
    expect(api.startTransfer).toHaveBeenCalledTimes(1)
  })

  it('顯示進度與完成結果', async () => {
    const w = await mountView()
    transferProgress!({ ...noTransfer(), state: 'running', sessionsTotal: 10, sessionsDone: 4, messagesCopied: 120 })
    await flushPromises()
    expect(w.get('[data-testid=transfer-progress]').text()).toContain('4 / 10')
    transferProgress!({ ...noTransfer(), state: 'done', sessionsTotal: 10, sessionsDone: 10, messagesCopied: 300 })
    await flushPromises()
    expect(w.get('[data-testid=transfer-result]').text()).toContain('新寫入 300 則訊息')
  })

  it('失敗時顯示原因；被拒絕時顯示訊息', async () => {
    const w = await mountView()
    transferProgress!({ ...noTransfer(), state: 'failed', error: '無法連線：帳號或密碼錯誤' })
    await flushPromises()
    expect(w.get('[data-testid=transfer-failed]').text()).toContain('帳號或密碼錯誤')
    api.startTransfer.mockResolvedValue(fail('VALIDATION', '資料庫版本較新，目前只能讀取，無法遷移。'))
    await w.get('[data-testid=transfer-start]').trigger('click')
    await w.get('[data-testid=transfer-confirm-yes]').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('只能讀取')
  })
})

describe('匯入的來源選擇（FR-14）', () => {
  it('預設匯入全部來源；勾選特定 Agent 時只匯入它們', async () => {
    const w = await mountView()
    await w.get('[data-testid=import-start]').trigger('click')
    await w.get('[data-testid=import-confirm-yes]').trigger('click')
    await flushPromises()
    expect(api.startImport).toHaveBeenLastCalledWith(undefined)

    const w2 = await mountView()
    await w2.get('[data-testid=import-src-codex]').setValue(true)
    await w2.get('[data-testid=import-src-gemini]').setValue(true)
    await w2.get('[data-testid=import-start]').trigger('click')
    expect(w2.get('[data-testid=import-confirm]').text()).toContain('Codex、Gemini')
    await w2.get('[data-testid=import-confirm-yes]').trigger('click')
    await flushPromises()
    expect(api.startImport).toHaveBeenLastCalledWith(['codex', 'gemini'])
  })
})

describe('管理者密碼變更', () => {
  const fill = async (w: any, cur: string, next: string, confirm: string) => {
    await w.get('[data-testid=pw-current]').setValue(cur)
    await w.get('[data-testid=pw-new]').setValue(next)
    await w.get('[data-testid=pw-confirm]').setValue(confirm)
    await w.get('[data-testid=pw-save]').trigger('submit')
    await flushPromises()
  }

  it('成功：呼叫 API、顯示訊息並清空欄位', async () => {
    const w = await mountView()
    await fill(w, '#6225', 'new-pass', 'new-pass')
    expect(api.changeAdminPassword).toHaveBeenCalledWith('#6225', 'new-pass')
    expect(w.get('[data-testid=pw-msg]').text()).toContain('已變更')
    expect((w.get('[data-testid=pw-current]').element as HTMLInputElement).value).toBe('')
    expect((w.get('[data-testid=pw-new]').element as HTMLInputElement).value).toBe('')
  })

  it('兩次新密碼不一致：不呼叫 API', async () => {
    const w = await mountView()
    await fill(w, '#6225', 'new-pass', 'other')
    expect(api.changeAdminPassword).not.toHaveBeenCalled()
    expect(w.get('[data-testid=pw-msg]').text()).toContain('不一致')
  })

  it('目前密碼錯誤：顯示伺服端訊息', async () => {
    api.changeAdminPassword.mockResolvedValue(fail('VALIDATION', '目前密碼不正確'))
    const w = await mountView()
    await fill(w, 'bad', 'new-pass', 'new-pass')
    expect(w.get('[data-testid=pw-msg]').text()).toContain('目前密碼不正確')
  })

  it('資料來源缺口：有缺口時顯示說明（含「不代表沒做」），沒有缺口時整區不顯示', async () => {
    const none = await mountView()
    expect(none.find('[data-testid="source-gaps"]').exists()).toBe(false)

    api.getSourceGaps.mockResolvedValue(ok([
      { source: 'gemini', code: 'antigravity_no_token_model', level: 'info', message: 'Antigravity 沒有 token。', howTo: '之後提供估算。' },
      { source: 'codex', code: 'codex_dir_missing', level: 'attention', message: '找不到 Codex 資料夾。' }
    ]))
    const w = await mountView()
    const box = w.get('[data-testid="source-gaps"]')
    expect(box.text()).toContain('不代表你沒有使用或沒有做')
    expect(box.text()).toContain('不會修改任何設定')
    expect(w.get('[data-testid="gap-antigravity_no_token_model"]').text()).toContain('之後提供估算')
    expect(w.get('[data-testid="gap-codex_dir_missing"]').classes()).toContain('attention')
  })

  it('取得缺口失敗時不影響設定畫面', async () => {
    api.getSourceGaps.mockRejectedValue(new Error('boom'))
    const w = await mountView()
    expect(w.find('[data-testid="source-gaps"]').exists()).toBe(false)
    expect(w.text()).toContain('設定')
  })
})
