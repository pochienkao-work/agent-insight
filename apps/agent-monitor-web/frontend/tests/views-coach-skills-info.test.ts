import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CARD_HELP } from '../src/app/coach-card-help'
import { currentUser, sessionChecked } from '../src/app/session'
import SkillIntelligenceView from '../src/app/views/SkillIntelligenceView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'

const mounted: VueWrapper[] = []
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})
beforeEach(() => {
  resetSession()
  currentUser.value = USER
  sessionChecked.value = true
})

const roadItem = (o: Record<string, unknown> = {}) => ({
  rank: 1, skillKey: 'task-planning', name: 'Task Planning', summary: '動手前先產出任務計畫', priority: 'high', reason: '改善建議「任務規劃」：…',
  area: 'task_planning', areaLabel: '任務規劃', evidence: [], confidence: 0.7, basis: 'llm', draft: null, ...o
})
const ROAD = (o: Record<string, unknown> = {}) => ({
  subjectCode: 'U-3f9a1c07be', run: { id: 3, ruleVersion: 2 }, disclaimer: '不得單獨作為考核', notice: 'n',
  roadmap: [roadItem(), roadItem({ rank: 2, skillKey: 'qa-reviewer', name: 'QA Reviewer', priority: 'medium' })], catalog: [], ...o
})
const EFF = { items: [{ skillKey: 'qa-reviewer', name: 'QA Reviewer', approvedAt: '2026-11-02T10:00:00Z', calledNow: 3, relatedBehavior: 'result_verification', relatedRate: 0.4 }], note: 'n' }
const ME = (): Record<string, Handler> => ({
  'GET /api/coach/me/skills/roadmap': { body: ROAD() },
  'GET /api/coach/me/skills/effectiveness': { body: EFF }
})
const dialog = () => document.body.querySelector('[data-testid="card-info-dialog"]') as HTMLElement | null

async function mountView(routes: Record<string, Handler>) {
  mockFetch(routes)
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(SkillIntelligenceView, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return w
}

describe('Skill 建議：卡片說明按鈕與對話框', () => {
  it('每張推薦卡片、使用概況、草稿審核的標題內（靠右）都有 info 按鈕；其他沒有', async () => {
    const w = await mountView(ME())
    for (const id of ['info-skill-task-planning', 'info-skill-qa-reviewer']) {
      const btn = w.get(`[data-testid="${id}"]`)
      expect(btn.attributes('aria-label')).toContain('說明')
      expect(btn.attributes('aria-haspopup')).toBe('dialog')
      expect(btn.element.closest('h3')).not.toBeNull()
    }
    expect(w.find('[data-testid="effectiveness"] > h3 [data-testid="info-skill_effectiveness"]').exists()).toBe(true)
    expect(w.find('[data-testid="draft-panel"] > h3 [data-testid="info-skill_draft"]').exists()).toBe(true)
    expect(w.findAll('.card-info-btn')).toHaveLength(4)
  })

  it('點推薦卡片的按鈕：顯示推薦說明（優先度、信心、為什麼推薦、產生草稿）', async () => {
    const w = await mountView(ME())
    expect(dialog()).toBeNull()
    await w.get('[data-testid="info-skill-qa-reviewer"]').trigger('click')
    expect(dialog()!.getAttribute('role')).toBe('dialog')
    expect(dialog()!.textContent).toContain(CARD_HELP.skill_roadmap_item.title)
    expect(document.body.querySelector('[data-testid="card-info-purpose"]')!.textContent).toBe(CARD_HELP.skill_roadmap_item.purpose)
    for (const t of ['優先度', '信心', '為什麼推薦', '產生草稿', '最少任務數']) expect(dialog()!.textContent, t).toContain(t)
  })

  it('使用概況與草稿審核各自對應自己的說明；可用關閉鈕與 ESC 關閉', async () => {
    const w = await mountView(ME())
    await w.get('[data-testid="info-skill_effectiveness"]').trigger('click')
    expect(dialog()!.textContent).toContain(CARD_HELP.skill_effectiveness.title)
    expect(dialog()!.textContent).toContain('目前被呼叫次數')
    ;(document.body.querySelector('[data-testid="card-info-close"]') as HTMLElement).click()
    await flushPromises()
    expect(dialog()).toBeNull()
    await w.get('[data-testid="info-skill_draft"]').trigger('click')
    expect(dialog()!.textContent).toContain(CARD_HELP.skill_draft.title)
    expect(dialog()!.textContent).toContain('安全掃描')
    expect(dialog()!.textContent).toContain('絕不會自動寫入或安裝')
    document.body.querySelector('[data-testid="card-info-backdrop"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(dialog()).toBeNull()
  })

  it('既有內容不受影響（推薦標題文字、優先度、信心）', async () => {
    const w = await mountView(ME())
    const it = w.get('[data-testid="skill-task-planning"]')
    expect(it.get('h3').text()).toContain('Task Planning')
    expect(it.text()).toContain('優先處理')
    expect(it.text()).toContain('信心 70%')
  })

  it('管理員：「檢視對象」卡片沒有 info 按鈕；推薦卡片有，草稿審核與使用概況本來就不顯示', async () => {
    currentUser.value = ADMIN
    const w = await mountView({
      'GET /api/admin/users': { body: [{ id: 2, account: 'alice', displayName: 'Alice', role: 'user', isActive: true, machines: [] }] },
      'GET /api/coach/subjects/2/skills/roadmap': { body: ROAD() }
    })
    await w.get('[data-testid="subject-select"]').setValue('2')
    await w.get('[data-testid="subject-select"]').trigger('change')
    await flushPromises()
    expect(w.find('[data-testid="switcher"] .card-info-btn, .card:has([data-testid="subject-select"]) .card-info-btn').exists()).toBe(false)
    expect(w.findAll('.card-info-btn')).toHaveLength(2)   // 兩張推薦卡片
    expect(w.find('[data-testid="info-skill_draft"]').exists()).toBe(false)
    expect(w.find('[data-testid="info-skill_effectiveness"]').exists()).toBe(false)
  })
})
