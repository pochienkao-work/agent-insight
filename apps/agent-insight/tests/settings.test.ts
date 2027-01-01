// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import SettingsView from '../src/views/SettingsView.vue'
import { lockAdmin, unlockAdmin } from '../src/admin-lock'
import { router } from '../src/router'

const ok = <T>(data: T) => ({ ok: true as const, data })

function api() {
  let keepThinking: string | null = null
  const setKeep = vi.fn(async (_kind: string, enabled: boolean) => {
    keepThinking = enabled ? '2026-12-31T00:00:00.000Z' : null
    return ok(null)
  })
  const lock = vi.fn(async () => {})
  window.api = {
    onDataChanged: vi.fn(() => () => {}),
    onGate: vi.fn(() => () => {}),
    onScanProgress: vi.fn(() => () => {}),
    lockAdmin: lock,
    setKeep,
    getSourceGaps: vi.fn(async () => ok([])),
    getScanStatus: vi.fn(async () => ok({ running: false, filesDone: 0, filesTotal: 0, messagesNew: 0, lastSummary: { filesFailed: 0, stats: { messagesNew: 2 } }, lastError: null })),
    getSettings: vi.fn(async () =>
      ok({
        gate: { state: 'offline', message: '', canCollect: true }, ingestUrl: 'https://ingest.example', configPath: 'c', dbPath: 'd', scanIntervalMinutes: 5,
        sourceDirs: [], keepToolResults: null, keepThinking, contentLimit: 10000, retentionDays: 180, pendingUploads: 3,
        lastUploadAt: null, lastUploadError: null, pricingSyncedAt: null, pricingVersion: null
      })
    )
  } as never
  return { setKeep, lock }
}

describe('設定頁', () => {
  it('開啟保存前須閱讀風險並確認；關閉不需確認；沒有單價維護', async () => {
    const { setKeep } = api()
    const w = mount(SettingsView)
    await flushPromises()
    const box = () => w.find<HTMLInputElement>('[data-testid="keep-thinking"]')
    expect(box().element.checked).toBe(false)
    await box().setValue(true)
    expect(setKeep).not.toHaveBeenCalled()
    expect(box().element.checked).toBe(false)
    expect(w.find('[data-testid="risk-dialog"]').text()).toContain('masking cannot guarantee complete detection')
    expect(w.find('[data-testid="risk-confirm"]').attributes('disabled')).toBeDefined()
    await w.find('[data-testid="risk-ack"]').setValue(true)
    await w.find('[data-testid="risk-confirm"]').trigger('click')
    await flushPromises()
    expect(setKeep).toHaveBeenLastCalledWith('thinking', true, true)
    expect(box().element.checked).toBe(true)
    await box().setValue(false)
    await flushPromises()
    expect(setKeep).toHaveBeenLastCalledWith('thinking', false, false)
    expect(w.text()).toContain('10,000')
    expect(w.text()).toContain('180 days')
    expect(w.find('[data-testid="scan-status"]').text()).toContain('Last scan: 2 new messages')
    expect(w.find('[data-testid="gate-state"]').text()).toContain('Disconnected')
    expect(w.find('[data-testid="pricing"]').text()).toContain('Not synced yet')
    w.unmount()
  })

  it('未解鎖不能進入，離開即上鎖', async () => {
    const { lock } = api()
    lockAdmin()
    await router.push('/settings')
    expect(router.currentRoute.value.path).toBe('/today')
    unlockAdmin()
    await router.push('/settings')
    expect(router.currentRoute.value.path).toBe('/settings')
    await router.push('/today')
    expect(lock).toHaveBeenCalledOnce()
    await router.push('/settings')
    expect(router.currentRoute.value.path).toBe('/today')
  })
})
