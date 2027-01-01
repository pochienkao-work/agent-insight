import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import AdminCoachEngineView from '../src/app/views/AdminCoachEngineView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'

const mounted: VueWrapper[] = []
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()))
beforeEach(() => {
  resetSession()
  currentUser.value = ADMIN
  sessionChecked.value = true
})

const set = (o: Record<string, unknown> = {}) => ({
  id: 2, version: 2, name: 'v2 預設規則（分層偵測）', params: { coverage_threshold: 0.5, min_tasks: 5 }, isActive: true,
  createdBy: 'system', createdAt: '2026-11-02T10:00:00Z', ...o
})
const detail = (o: Record<string, unknown> = {}) => ({
  ...set(), checksum: 'abc', usedByRuns: 3, hasBehaviorRules: true,
  behaviors: [
    { key: 'skill_invocation', label: 'Skill 呼叫', level: 'A', detectionMode: 'rule', definition: '', rules: [{ key: 'skill.fact', kind: 'skill', confidence: 0.9, llmConfirm: false }] },
    { key: 'task_planning', label: '任務規劃', level: 'B', detectionMode: 'rule_then_llm', definition: '在動手前先規劃', rules: [{ key: 'plan.user', kind: 'text', confidence: 0.5, llmConfirm: true }] },
    { key: 'problem_definition', label: '問題定義', level: 'C', detectionMode: 'llm', definition: '描述問題', rules: [] }
  ],
  ...o
})
const tier = (o = {}) => ({ base_url: '', model: '', api_key_env: '', timeout_s: 60, max_tokens: 700, ...o })
const llmCfg = (o: Record<string, unknown> = {}) => ({
  enabled: false, allowCloud: false,
  purposes: { task_category: 'local', behavior_confirm: 'local', behavior_judge: 'local', recommendation: 'cloud', skill_draft: 'cloud' },
  tiers: { local: tier(), cloud: tier() }, sensitivePurposes: ['task_category', 'behavior_confirm', 'behavior_judge'],
  availability: { task_category: false, behavior_confirm: false, behavior_judge: false, recommendation: false, skill_draft: false },
  last24h: { calls: 0, errors: 0, invalid: 0, tokensIn: 0, tokensOut: 0 }, cachedResults: 0, ...o
})

const OK = (): Record<string, Handler> => ({
  'GET /api/admin/coach/rule-sets/2': { body: detail() },
  'GET /api/admin/coach/rule-sets': { body: [set(), set({ id: 1, version: 1, name: 'v1 初始', isActive: false })] },
  'GET /api/admin/coach/llm/calls': {
    body: [{ id: 1, runId: 3, purpose: 'behavior_judge', tier: 'local', provider: 'openai-compat', model: 'qwen', promptVersion: 'behavior_judge@v1', status: 'error', error: 'HTTP 500', tokensIn: null, tokensOut: null, latencyMs: 20, at: '2026-11-02T10:00:00Z' }]
  },
  'GET /api/admin/coach/llm': { body: llmCfg() },
  'GET /api/admin/coach/evidence-summary': {
    body: {
      run: { id: 3, ruleVersion: 2 },
      behaviors: [{ behavior: 'task_planning', detector: 'rule+llm', count: 12, avgConfidence: 0.65 }],
      categories: [{ category: 'Coding', count: 154 }, { category: 'Debugging', count: 33 }]
    }
  }
})

async function mountView(routes: Record<string, Handler>) {
  const f = mockFetch(routes)
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(AdminCoachEngineView, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return { w, f }
}

describe('規則與 LLM 管理', () => {
  it('顯示規則集版本、行為偵測模式、LLM 停用提示、呼叫稽核與證據彙總', async () => {
    const { w } = await mountView(OK())
    expect(w.findAll('[data-testid="ruleset-table"] tbody tr')).toHaveLength(2)
    expect(w.get('[data-testid="ruleset-row-2"]').text()).toContain('啟用中')
    expect(w.get('[data-testid="ruleset-row-1"]').find('[data-testid="ruleset-activate"]').exists()).toBe(true)
    expect(w.get('[data-testid="ruleset-row-2"]').find('[data-testid="ruleset-activate"]').exists()).toBe(false)
    const rows = w.findAll('[data-testid="behavior-table"] tbody tr')
    expect(rows).toHaveLength(3)
    expect((w.get('[data-testid="behavior-task_planning"] [data-testid="mode-select"]').element as HTMLSelectElement).value).toBe('rule_then_llm')
    expect(w.text()).toContain('已被 3 次批次使用，唯讀')
    expect(w.get('[data-testid="llm-off"]').text()).toContain('停用')
    expect(w.get('[data-testid="calls-table"]').text()).toContain('HTTP 500')
    expect(w.get('[data-testid="evidence-table"]').text()).toContain('規則＋LLM')
    expect(w.get('[data-testid="category-list"]').text()).toContain('Coding 154')
  })

  it('含對話片段的用途不可選雲端；非敏感用途可選', async () => {
    const { w } = await mountView(OK())
    expect((w.get('[data-testid="purpose-task_category"] [data-testid="purpose-tier"]').element as HTMLSelectElement).disabled).toBe(true)
    expect((w.get('[data-testid="purpose-behavior_judge"] [data-testid="purpose-tier"]').element as HTMLSelectElement).disabled).toBe(true)
    expect((w.get('[data-testid="purpose-skill_draft"] [data-testid="purpose-tier"]').element as HTMLSelectElement).disabled).toBe(false)
    expect(w.get('[data-testid="purpose-task_category"]').text()).toContain('含對話片段')
    expect(w.get('[data-testid="purpose-skill_draft"]').text()).toContain('不可用')
  })

  it('修改偵測模式後才可新增版本，送出的只有被修改的行為；不會修改現有版本', async () => {
    const { w, f } = await mountView({ ...OK(), 'POST /api/admin/coach/rule-sets': { status: 201, body: detail({ id: 3, version: 3, isActive: false, usedByRuns: 0 }) } })
    expect((w.get('[data-testid="version-create"]').element as HTMLButtonElement).disabled).toBe(true)
    await w.get('[data-testid="behavior-task_planning"] [data-testid="mode-select"]').setValue('off')
    expect(w.get('[data-testid="behavior-task_planning"]').text()).toContain('已修改')
    await w.get('[data-testid="version-name"]').setValue('關閉規劃')
    await w.get('[data-testid="version-mintasks"]').setValue('3')
    await w.get('[data-testid="version-form"]').trigger('submit')
    await flushPromises()
    const post = f.calls.find((c) => c.method === 'POST')!
    expect(post.url).toBe('/api/admin/coach/rule-sets')
    expect(post.body).toEqual({ baseId: 2, name: '關閉規劃', modes: { task_planning: 'off' }, params: { min_tasks: 3 } })
    expect(f.calls.filter((c) => c.method === 'PUT' || c.method === 'PATCH')).toHaveLength(0)
    expect(w.get('[data-testid="notice"]').text()).toContain('尚未啟用')
  })

  it('改回原模式視為沒有修改', async () => {
    const { w } = await mountView(OK())
    const sel = w.get('[data-testid="behavior-task_planning"] [data-testid="mode-select"]')
    await sel.setValue('off')
    await sel.setValue('rule_then_llm')
    expect((w.get('[data-testid="version-create"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('啟用舊版本呼叫 activate API', async () => {
    const { w, f } = await mountView({ ...OK(), 'POST /api/admin/coach/rule-sets/1/activate': { body: detail({ id: 1, version: 1 }) } })
    await w.get('[data-testid="ruleset-row-1"] [data-testid="ruleset-activate"]').trigger('click')
    await flushPromises()
    expect(f.calls.some((c) => c.method === 'POST' && c.url === '/api/admin/coach/rule-sets/1/activate')).toBe(true)
  })

  it('儲存 LLM 設定送出完整設定；金鑰欄位只有環境變數名稱；後端驗證錯誤會顯示', async () => {
    const { w, f } = await mountView({ ...OK(), 'PUT /api/admin/coach/llm': { status: 400, body: { detail: '啟用 LLM 時，local 需要填寫 base_url 與 model' } } })
    expect(w.get('[data-testid="local-key-env"]').attributes('placeholder')).toContain('不要貼金鑰')
    await w.get('[data-testid="llm-enabled"]').setValue(true)
    await w.get('[data-testid="llm-form"]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid="action-error"]').text()).toContain('base_url')
    const put = f.calls.find((c) => c.method === 'PUT')!
    expect((put.body as { enabled: boolean }).enabled).toBe(true)
    expect(Object.keys(put.body as object).sort()).toEqual(['allowCloud', 'enabled', 'purposes', 'tiers'])
  })

  it('載入失敗顯示訊息', async () => {
    const { w } = await mountView({ 'GET /api/admin/coach/rule-sets': { status: 500, body: { detail: '壞了' } } })
    expect(w.get('[data-testid="load-error"]').text()).toContain('壞了')
  })

  it('沒有成功批次時證據彙總顯示空狀態', async () => {
    const { w } = await mountView({ ...OK(), 'GET /api/admin/coach/evidence-summary': { body: { run: null, behaviors: [], categories: [] } } })
    expect(w.get('[data-testid="evidence-empty"]').exists()).toBe(true)
  })
})

describe('路由權限', () => {
  it('一般使用者不得進入；管理者可進入', async () => {
    mockFetch({})
    currentUser.value = USER
    const r1 = makeRouter()
    await r1.push('/admin/coach-engine')
    expect(r1.currentRoute.value.name).toBe('today')
    currentUser.value = ADMIN
    const r2 = makeRouter()
    await r2.push('/admin/coach-engine')
    expect(r2.currentRoute.value.name).toBe('admin-coach-engine')
  })
})
