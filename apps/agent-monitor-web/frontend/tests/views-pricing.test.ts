import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import AdminPricingView from '../src/app/views/AdminPricingView.vue'
import ConversationsView from '../src/app/views/ConversationsView.vue'
import { fmtCost } from '../src/app/format'
import { currentUser, sessionChecked } from '../src/app/session'
import { makeRouter, mockFetch, resetSession, USER } from './helpers'

// 模型單價與保存期限、對話動作時間軸。全為假資料。
const version = { id: 1, model: 'public-m', inputPerMtok: 2, outputPerMtok: 1, cacheWritePerMtok: 0, cacheReadPerMtok: 0, effectiveFrom: '1970-01-01T00:00:00+00:00' }
const overview = (writable = true) => ({
  writable,
  reason: writable ? null : '資料庫尚未授權',
  models: [
    { model: 'code-name', current: null, history: [], hasUsage: true, pricedAs: null, aliasHistory: [] },
    { model: 'public-m', current: version, history: [version], hasUsage: true, pricedAs: null, aliasHistory: [] }
  ],
  retention: { detailDays: 180, updatedAt: '2026-12-01T00:00:00+00:00', updatedBy: null }
})

async function mountPricing(body = overview()) {
  const f = mockFetch({
    'GET /api/admin/pricing': { body },
    'POST /api/admin/pricing/aliases': { body: { created: true } },
    'PUT /api/admin/pricing/retention': { body: { detailDays: 30 } }
  })
  const w = mount(AdminPricingView)
  await flushPromises()
  return { w, f }
}

describe('模型單價與保存期限', () => {
  beforeEach(resetSession)

  it('未設定單價的模型可對應到已有單價的模型', async () => {
    const { w, f } = await mountPricing()
    expect(w.get('[data-testid=unpriced-warning]').text()).toContain('code-name')
    await w.get('[data-testid=alias-select]').setValue('public-m')
    await w.get('[data-testid=alias-save]').trigger('click')
    await flushPromises()
    expect(f.calls.find((c) => c.method === 'POST')).toMatchObject({ url: '/api/admin/pricing/aliases', body: { model: 'code-name', pricedAs: 'public-m' } })
  })

  it('縮短保存期限需要再次確認', async () => {
    const { w, f } = await mountPricing()
    await w.get('[data-testid=retention-days]').setValue('30')
    await w.get('[data-testid=retention-save]').trigger('submit')
    await flushPromises()
    expect(f.calls.some((c) => c.method === 'PUT')).toBe(false)
    expect(w.get('[data-testid=confirm-dialog]').text()).toContain('無法復原')
    await w.get('[data-testid=confirm-ok]').trigger('click')
    await flushPromises()
    expect(f.calls.find((c) => c.method === 'PUT')!.body).toEqual({ detailDays: 30 })
  })

  it('沒有寫入權限時顯示原因並停用輸入', async () => {
    const { w } = await mountPricing(overview(false))
    expect(w.get('[data-testid=pricing-readonly]').text()).toContain('尚未授權')
    expect((w.get('[data-testid=new-model-save]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('估算金額另外列出，不併入實測金額', () => {
    expect(fmtCost({ costUsd: 0, costAvailable: false, estimatedMessages: 2, estimatedCostUsd: 4 })).toMatch(/^—　另估算 .*4.*未併入/)
  })
})

describe('對話動作時間軸', () => {
  beforeEach(resetSession)

  it('顯示指令（沒有時顯示「—」）、子 Agent 標記與主對話連結', async () => {
    const session = { sessionId: 'kid', source: 'antigravity', title: null, projectId: 1, folderKey: 'p', displayPath: null, firstTs: null, lastTs: null, messages: 2, tokens: 0, hasTokens: false, changedFiles: 0, isSubagent: true, agentName: 'research' }
    const call = (name: string, input: string | null) => ({ name, input, filePath: null, skillName: null, actionKind: null })
    mockFetch({
      'GET /api/data/sessions': { body: [] },
      'GET /api/data/sessions/kid/outputs': { body: { session, files: [] } },
      'GET /api/data/sessions/kid': { body: { session, parent: { sessionId: 'main', title: '主要任務', agentName: null }, children: [], messages: [
        { messageId: 1, role: 'user', ts: '2026-12-01T00:00:00Z', model: null, skill: null, command: null, sidechain: true, text: '派工', toolCalls: [] },
        { messageId: 2, role: 'assistant', ts: '2026-12-01T00:00:01Z', model: 'm', skill: null, command: null, sidechain: true, text: '', toolCalls: [call('run_command', 'pytest -q'), call('browser_navigate', null)] }
      ] } }
    })
    currentUser.value = USER
    sessionChecked.value = true
    const router = makeRouter()
    router.push('/conversations?session=kid')
    await router.isReady()
    const w = mount(ConversationsView, { global: { plugins: [router] } })
    await flushPromises()
    await w.get('[data-testid=toggle-all]').trigger('click')
    expect(w.findAll('[data-testid=tool-call]').map((x) => x.find('pre').text())).toEqual(['pytest -q', '—'])
    expect(w.get('[data-testid=subagent-info]').text()).toContain('research')
    expect(w.get('[data-testid=parent-link]').text()).toContain('主要任務')
    expect(w.text()).toContain('派工內容')
  })
})
