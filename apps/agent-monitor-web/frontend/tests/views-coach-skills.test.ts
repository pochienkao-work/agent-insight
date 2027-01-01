import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import SkillIntelligenceView from '../src/app/views/SkillIntelligenceView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'
import * as fx from './fixtures-admin'

const mounted: VueWrapper[] = []
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()))
beforeEach(() => {
  resetSession()
  currentUser.value = USER
  sessionChecked.value = true
})

const PASS = { passed: true, scannerVersion: 'sc1', findings: [], blocking: 0, warnings: 0 }
const FAIL = { passed: false, scannerVersion: 'sc1', findings: [{ severity: 'block', code: 'dangerous_command', message: '含危險指令：遞迴刪除（rm -r）', line: 12 }, { severity: 'warn', code: 'external_url', message: '含外部連結，請確認來源可信', line: 3 }], blocking: 1, warnings: 1 }
const CONTENT = '---\nname: task-planning\ndescription: >\n  Plan.\n---\n## Objective\n'

const roadItem = (o: Record<string, unknown> = {}) => ({
  rank: 1, skillKey: 'task-planning', name: 'Task Planning', summary: '動手前先產出任務計畫', priority: 'high', reason: '改善建議「任務規劃」：在 10 個適用任務中…',
  area: 'task_planning', areaLabel: '任務規劃', evidence: [{ type: 'rate', explorer: { behavior: 'task_planning' } }], confidence: 0.7, basis: 'llm', draft: null, ...o
})
const ROAD = (o: Record<string, unknown> = {}) => ({
  subjectCode: 'U-3f9a1c07be', run: { id: 3, ruleVersion: 2 }, disclaimer: '分數是依可觀察的互動紀錄推得的暫行指標，不得單獨作為考核…', notice: 'n',
  roadmap: [roadItem(), roadItem({ rank: 2, skillKey: 'qa-reviewer', name: 'QA Reviewer', priority: 'medium', draft: { id: 7, version: 1, status: 'approved' } })], catalog: [], ...o
})
const draft = (o: Record<string, unknown> = {}) => ({
  id: 5, skillKey: 'task-planning', name: 'Task Planning', version: 1, status: 'draft', generatedBy: 'template', scan: PASS, edited: false,
  createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-02T10:00:00Z', reviewedAt: null, content: CONTENT, originalContent: CONTENT, ...o
})
const OK = (): Record<string, Handler> => ({
  'GET /api/coach/me/skills/roadmap': { body: ROAD() },
  'GET /api/coach/me/skills/effectiveness': { body: { items: [{ skillKey: 'qa-reviewer', name: 'QA Reviewer', approvedAt: '2026-11-02T10:00:00Z', calledNow: 3, relatedBehavior: 'result_verification', relatedRate: 0.4 }], note: '僅並列目前被呼叫次數與相關行為比率，不以次數當作能力；前後比較需要月度快照' } }
})

async function mountView(routes: Record<string, Handler>) {
  const f = mockFetch(routes)
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(SkillIntelligenceView, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return { w, f }
}

describe('Skill 建議（本人）', () => {
  it('顯示 Roadmap：排名、優先度、推薦理由、信心、對應改善領域與證據連結；強調不會自動安裝', async () => {
    const { w } = await mountView(OK())
    expect(w.text()).toContain('系統不會把任何東西安裝到你的 Agent')
    const it = w.get('[data-testid="skill-task-planning"]')
    expect(it.text()).toContain('1')
    expect(it.text()).toContain('優先處理')
    expect(it.text()).toContain('信心 70%')
    expect(it.get('[data-testid="reason"]').text()).toContain('為什麼推薦')
    expect(it.text()).toContain('對應改善領域：任務規劃')
    expect(it.get('[data-testid="evidence-link"]').attributes('href')).toContain('behavior=task_planning')
    expect(w.get('[data-testid="disclaimer"]').text()).toContain('不得單獨作為考核')
  })

  it('已核准 Skill 的使用概況不以次數當能力', async () => {
    const { w } = await mountView(OK())
    const e = w.get('[data-testid="effectiveness"]').text()
    expect(e).toContain('被呼叫 3 次')
    expect(e).toContain('40%')
    expect(e).toContain('不以次數當作能力')
  })

  it('產生草稿：POST 後在審核面板顯示內容、狀態與掃描結果', async () => {
    const { w, f } = await mountView({ ...OK(), 'POST /api/coach/me/skills/task-planning/draft': { status: 201, body: draft() } })
    await w.get('[data-testid="skill-task-planning"] [data-testid="gen"]').trigger('click')
    await flushPromises()
    expect(f.calls.some((c) => c.method === 'POST' && c.url === '/api/coach/me/skills/task-planning/draft')).toBe(true)
    expect(w.get('[data-testid="status"]').text()).toBe('待審核')
    expect((w.get('[data-testid="content"]').element as HTMLTextAreaElement).value).toBe(CONTENT)
    expect(w.get('[data-testid="scan"]').text()).toContain('安全掃描通過')
    expect(w.get('[data-testid="draft-panel"]').text()).toContain('範本產生，待審核')
    expect(w.get('[data-testid="notice"]').text()).toContain('尚未啟用')
  })

  it('掃描未通過：顯示阻擋原因與行號，且不能核准', async () => {
    const { w } = await mountView({ ...OK(), 'POST /api/coach/me/skills/task-planning/draft': { status: 201, body: draft({ scan: FAIL, status: 'modified' }) } })
    await w.get('[data-testid="gen"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="scan"]').text()).toContain('未通過')
    expect(w.get('[data-testid="scan"]').text()).toContain('【阻擋】含危險指令')
    expect(w.get('[data-testid="scan"]').text()).toContain('第 12 行')
    expect((w.get('[data-testid="approve"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('修改後必須先儲存才能核准；儲存送出內容', async () => {
    const { w, f } = await mountView({
      ...OK(), 'POST /api/coach/me/skills/task-planning/draft': { status: 201, body: draft() },
      'PUT /api/coach/me/skill-drafts/5': { body: draft({ status: 'modified', content: CONTENT + '- x\n', edited: true }) }
    })
    await w.get('[data-testid="gen"]').trigger('click')
    await flushPromises()
    expect((w.get('[data-testid="save"]').element as HTMLButtonElement).disabled).toBe(true)     // 沒改動
    await w.get('[data-testid="content"]').setValue(CONTENT + '- x\n')
    expect((w.get('[data-testid="approve"]').element as HTMLButtonElement).disabled).toBe(true)   // 有未儲存的修改
    await w.get('[data-testid="save"]').trigger('click')
    await flushPromises()
    expect(f.calls.find((c) => c.method === 'PUT')!.body).toEqual({ content: CONTENT + '- x\n' })
    expect(w.get('[data-testid="status"]').text()).toBe('已修改，待審核')
    expect((w.get('[data-testid="approve"]').element as HTMLButtonElement).disabled).toBe(false)
  })

  it('核准後鎖定內容，只提供下載與複製，並說明不會自動安裝', async () => {
    const { w } = await mountView({
      ...OK(), 'POST /api/coach/me/skills/task-planning/draft': { status: 201, body: draft() },
      'POST /api/coach/me/skill-drafts/5/approve': { body: draft({ status: 'approved', reviewedAt: '2026-11-02T11:00:00Z' }) }
    })
    await w.get('[data-testid="gen"]').trigger('click')
    await flushPromises()
    await w.get('[data-testid="approve"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="status"]').text()).toBe('已核准')
    expect((w.get('[data-testid="content"]').element as HTMLTextAreaElement).readOnly).toBe(true)
    expect(w.find('[data-testid="save"]').exists()).toBe(false)
    expect(w.find('[data-testid="approve"]').exists()).toBe(false)
    expect(w.get('[data-testid="download"]').attributes('href')).toBe('/api/coach/me/skill-drafts/5/download')
    expect(w.get('[data-testid="approved-note"]').text()).toContain('不會自動安裝')
  })

  it('拒絕草稿；已核准的項目可以產生新版本；後端錯誤顯示訊息', async () => {
    const { w } = await mountView({
      ...OK(), 'POST /api/coach/me/skills/task-planning/draft': { status: 201, body: draft() },
      'POST /api/coach/me/skill-drafts/5/reject': { body: draft({ status: 'rejected', reviewedAt: 'x' }) }
    })
    expect(w.get('[data-testid="skill-qa-reviewer"] [data-testid="gen"]').text()).toContain('產生新版本草稿')
    await w.get('[data-testid="skill-task-planning"] [data-testid="gen"]').trigger('click')
    await flushPromises()
    await w.get('[data-testid="reject"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="status"]').text()).toBe('已拒絕')
    const bad = await mountView({ ...OK(), 'POST /api/coach/me/skills/task-planning/draft': { status: 409, body: { detail: '這個 Skill 已有待審核的草稿，請先核准或拒絕' } } })
    await bad.w.get('[data-testid="skill-task-planning"] [data-testid="gen"]').trigger('click')
    await flushPromises()
    expect(bad.w.get('[data-testid="action-error"]').text()).toContain('待審核的草稿')
  })

  it('查看既有草稿：載入內容', async () => {
    const { w, f } = await mountView({ ...OK(), 'GET /api/coach/me/skill-drafts/7': { body: draft({ id: 7, status: 'approved', skillKey: 'qa-reviewer' }) } })
    await w.get('[data-testid="skill-qa-reviewer"] [data-testid="open"]').trigger('click')
    await flushPromises()
    expect(f.calls.some((c) => c.url === '/api/coach/me/skill-drafts/7')).toBe(true)
    expect(w.get('[data-testid="status"]').text()).toBe('已核准')
  })

  it('沒有批次與沒有推薦的空狀態；載入失敗顯示訊息', async () => {
    const none = await mountView({ 'GET /api/coach/me/skills/roadmap': { body: ROAD({ run: null, roadmap: [] }) }, 'GET /api/coach/me/skills/effectiveness': { body: { items: [], note: '' } } })
    expect(none.w.get('[data-testid="no-run"]').exists()).toBe(true)
    const empty = await mountView({ 'GET /api/coach/me/skills/roadmap': { body: ROAD({ roadmap: [] }) }, 'GET /api/coach/me/skills/effectiveness': { body: { items: [], note: '' } } })
    expect(empty.w.get('[data-testid="roadmap-empty"]').text()).toContain('不等於沒有需要')
    const bad = await mountView({ 'GET /api/coach/me/skills/roadmap': { status: 500, body: { detail: '壞了' } } })
    expect(bad.w.get('[data-testid="load-error"]').text()).toContain('壞了')
  })
})

describe('Skill 建議（管理員）', () => {
  beforeEach(() => {
    currentUser.value = ADMIN
  })

  it('先選擇使用者；只能檢視推薦，沒有草稿操作', async () => {
    const { w, f } = await mountView({ 'GET /api/admin/users': { body: [fx.adminRow(), fx.adminUser()] }, 'GET /api/coach/subjects/2/skills/roadmap': { body: ROAD() } })
    expect(w.get('[data-testid="pick-hint"]').exists()).toBe(true)
    expect(f.calls.some((c) => c.url.startsWith('/api/coach/'))).toBe(false)
    await w.get('[data-testid="subject-select"]').setValue('2')
    await flushPromises()
    expect(f.calls.some((c) => c.url === '/api/coach/subjects/2/skills/roadmap')).toBe(true)
    expect(w.find('[data-testid="skill-task-planning"]').exists()).toBe(true)
    expect(w.find('[data-testid="gen"]').exists()).toBe(false)
    expect(w.find('[data-testid="draft-panel"]').exists()).toBe(false)
    expect(f.calls.some((c) => c.url.includes('effectiveness'))).toBe(false)
    expect(w.text()).toContain('不可檢視或代為核准')
  })
})

describe('路由', () => {
  it('登入使用者可進入；未登入導向登入', async () => {
    mockFetch({})
    const r = makeRouter()
    await r.push('/coach/skills')
    expect(r.currentRoute.value.name).toBe('coach-skills')
    currentUser.value = null
    const r2 = makeRouter()
    await r2.push('/coach/skills')
    expect(r2.currentRoute.value.name).toBe('login')
  })
})
