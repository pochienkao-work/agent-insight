import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CARD_HELP } from '../src/app/coach-card-help'
import CardInfoDialog from '../src/app/components/CardInfoDialog.vue'
import { currentUser, sessionChecked } from '../src/app/session'
import CoachDashboardView from '../src/app/views/CoachDashboardView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'
import * as fx from './fixtures-admin'

const KEYS = ['collaboration_score', 'thinking', 'working', 'agent_collaboration', 'improvement_coach', 'behavior_evolution', 'evidence_explorer', 'observability_coverage']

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

const PERIOD = { from: '2026-10-03T00:00:00Z', to: '2026-11-04T00:00:00Z' }
const blk = (key: string, o: Record<string, unknown> = {}) => ({ key, title: key, period: PERIOD, coverage: null, insufficient: null, ...o })
const DASH = () => ({
  subjectCode: 'U-3f9a1c07be', hasData: true, note: null,
  meta: { simulated: false, period: PERIOD, run: { id: 3, startedAt: '2026-11-02T10:00:00Z' }, ruleVersion: 2, calibration: 'uncalibrated', disclaimer: '不得單獨作為考核' },
  blocks: [
    blk('collaboration_score', { overall: 72.5, status: 'ok', maturity: { status: 'ok', level: 'L3', name: 'Advanced User' }, workMode: { label: '對話與工具並用' }, tendencies: [] }),
    blk('thinking', { score: 68, status: 'ok', tasks: 12, coverage: 0.9, components: [] }),
    blk('working', { score: null, status: 'insufficient', tasks: 12, coverage: 0.2, insufficient: '有效覆蓋率 20% 低於門檻 50%', components: [] }),
    blk('agent_collaboration', { score: 60, status: 'ok', coverage: 0.8, components: [], strategy: { agentDistribution: [] } }),
    blk('improvement_coach', { top: [], planProgress: { done: 1, total: 3 }, notEvaluated: [], insufficient: '資料不足', skillRoadmap: [] }),
    blk('behavior_evolution', { available: false, insufficient: '尚無歷史快照' }),
    blk('evidence_explorer', { total: 42, byBehavior: [], link: '/coach/evidence' }),
    blk('observability_coverage', { sources: [], params: { coverage_threshold: 0.5, min_tasks: 5 }, dimensionCoverage: { thinking: 0.9, working: 0.2, collaboration: 0.8 } })
  ]
})
const GROUP = () => ({
  meta: { type: 'team', simulated: false, period: PERIOD, run: { id: 3, startedAt: 'x' }, ruleVersion: 2, calibration: 'uncalibrated', disclaimer: '不得單獨作為考核' },
  team: { id: 1, name: '研發一組', asOf: '2026-11-02' }, minTeamSize: 3,
  aggregate: {
    members: 4, withData: 3, suppressed: false,
    dimensions: { thinking: { label: '思考模式', scored: 3, insufficient: 0, mean: 66.5, median: 67, distribution: {}, meanCoverage: 0.9 } },
    maturity: {}, tendencies: {}, recommendationAreas: [], tasksBySource: { 'claude-code': 20 }
  }, evolution: { available: false }
})

async function mountView(routes: Record<string, Handler>) {
  mockFetch(routes)
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(CoachDashboardView, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return w
}
const dialog = () => document.body.querySelector('[data-testid="card-info-dialog"]') as HTMLElement | null

describe('協作總覽：卡片說明按鈕與對話框（個人模式）', () => {
  const ROUTES = { 'GET /api/coach/me/dashboard': { body: DASH() } }

  it('八張卡片的標題內（靠右）都有 info 按鈕，且帶 aria-label', async () => {
    const w = await mountView(ROUTES)
    for (const k of KEYS) {
      const btn = w.find(`[data-testid="block-${k}"] > h3 [data-testid="info-${k}"]`)
      expect(btn.exists(), k).toBe(true)
      expect(btn.attributes('aria-label'), k).toContain('說明')
      expect(btn.attributes('aria-haspopup'), k).toBe('dialog')
    }
    expect(w.findAll('.card-info-btn')).toHaveLength(8)
  })

  it('點按鈕開啟對應卡片的說明；Thinking 與 Working 各自對應', async () => {
    const w = await mountView(ROUTES)
    expect(dialog()).toBeNull()
    await w.get('[data-testid="info-thinking"]').trigger('click')
    expect(dialog()!.getAttribute('role')).toBe('dialog')
    expect(dialog()!.getAttribute('aria-modal')).toBe('true')
    expect(dialog()!.textContent).toContain(CARD_HELP.thinking.title)
    expect(document.body.querySelector('[data-testid="card-info-purpose"]')!.textContent).toBe(CARD_HELP.thinking.purpose)
    expect(dialog()!.textContent).toContain('問題拆解')
    ;(document.body.querySelector('[data-testid="card-info-close"]') as HTMLElement).click()
    await flushPromises()
    expect(dialog()).toBeNull()
    await w.get('[data-testid="info-working"]').trigger('click')
    expect(dialog()!.textContent).toContain(CARD_HELP.working.title)
    expect(dialog()!.textContent).toContain('返工')
  })

  it('可用右上角關閉鈕、ESC、點背景關閉', async () => {
    const w = await mountView(ROUTES)
    const open = async () => {
      await w.get('[data-testid="info-evidence_explorer"]').trigger('click')
      expect(dialog()).not.toBeNull()
    }
    await open()
    ;(document.body.querySelector('[data-testid="card-info-close"]') as HTMLElement).click()
    await flushPromises()
    expect(dialog()).toBeNull()

    await open()
    document.body.querySelector('[data-testid="card-info-backdrop"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(dialog()).toBeNull()

    await open()
    ;(document.body.querySelector('[data-testid="card-info-backdrop"]') as HTMLElement).click()   // 點背景（target 即 backdrop）
    await flushPromises()
    expect(dialog()).toBeNull()
  })

  it('點對話框內容不會關閉；一次只開一個', async () => {
    const w = await mountView(ROUTES)
    await w.get('[data-testid="info-agent_collaboration"]').trigger('click')
    ;(document.body.querySelector('[data-testid="card-info-purpose"]') as HTMLElement).click()
    await flushPromises()
    expect(dialog()).not.toBeNull()
    expect(document.body.querySelectorAll('[data-testid="card-info-dialog"]')).toHaveLength(1)
  })

  it('既有卡片內容不受影響（標題文字、分數）', async () => {
    const w = await mountView(ROUTES)
    expect(w.get('[data-testid="block-collaboration_score"] > h3').text()).toBe('AI 協作總覽')
    expect(w.get('[data-testid="overall"]').text()).toBe('72.5')
  })
})

describe('協作總覽：不該出現 info 按鈕的地方', () => {
  beforeEach(() => {
    currentUser.value = ADMIN
  })
  const ADMIN_ROUTES = (): Record<string, Handler> => ({
    'GET /api/admin/users': { body: [fx.adminRow(), fx.adminUser()] },
    'GET /api/admin/coach/teams': { body: [{ id: 1, name: '研發一組', description: '', isActive: true, createdAt: 'x', currentMembers: 4, totalMemberships: 4 }] },
    'GET /api/coach/subjects/2/dashboard': { body: DASH() },
    'GET /api/admin/coach/dashboard': { body: GROUP() }
  })

  it('管理員切換器卡片沒有 info 按鈕；選擇使用者後 8 張卡有', async () => {
    const w = await mountView(ADMIN_ROUTES())
    expect(w.find('[data-testid="switcher"] .card-info-btn').exists()).toBe(false)
    await w.get('[data-testid="subject-select"]').setValue('2')
    await flushPromises()
    expect(w.findAll('.card-info-btn')).toHaveLength(8)
  })

  it('團隊／全體模式的彙總卡沒有 info 按鈕', async () => {
    const w = await mountView(ADMIN_ROUTES())
    await w.get('[data-testid="mode-team"]').trigger('click')
    await w.get('[data-testid="team-select"]').setValue('1')
    await flushPromises()
    expect(w.find('[data-testid="aggregate"]').exists()).toBe(true)
    expect(w.findAll('.card-info-btn')).toHaveLength(0)
  })
})

describe('CardInfoDialog 元件', () => {
  it('顯示用途、數值表（含計算方式缺漏時顯示「—」）與備註，並在點背景／ESC／關閉鈕時 emit close', async () => {
    const w = mount(CardInfoDialog, {
      props: { title: '測試卡', purpose: '這是用途', items: [{ name: 'A', meaning: '甲', calc: 'x ÷ y' }, { name: 'B', meaning: '乙' }], notes: ['備註一'] },
      attachTo: document.body
    })
    mounted.push(w)
    const root = document.body
    expect(root.querySelector('#card-info-title')!.textContent).toBe('測試卡')
    expect(root.querySelector('[data-testid="card-info-purpose"]')!.textContent).toBe('這是用途')
    const rows = root.querySelectorAll('[data-testid="card-info-items"] tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('x ÷ y')
    expect(rows[1].textContent).toContain('—')
    expect(root.querySelector('[data-testid="card-info-notes"]')!.textContent).toContain('備註一')

    ;(root.querySelector('[data-testid="card-info-close"]') as HTMLElement).click()
    root.querySelector('[data-testid="card-info-backdrop"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    ;(root.querySelector('[data-testid="card-info-backdrop"]') as HTMLElement).click()
    expect(w.emitted('close')).toHaveLength(3)
  })

  it('開啟時焦點移入對話框，關閉（卸載）後回到觸發元素', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    const w = mount(CardInfoDialog, { props: { title: 't', purpose: 'p', items: [] }, attachTo: document.body })
    await flushPromises()
    expect(document.activeElement).toBe(dialog())
    w.unmount()
    expect(document.activeElement).toBe(trigger)
  })
})

describe('說明文案完整性（coach-card-help.ts）', () => {
  it('協作總覽八張卡與 Skill 建議頁三種卡片皆有用途與至少一個數值說明，且每個數值都有意義說明', () => {
    const SKILL_KEYS = ['skill_roadmap_item', 'skill_effectiveness', 'skill_draft']
    expect(Object.keys(CARD_HELP).sort()).toEqual([...KEYS, ...SKILL_KEYS].sort())
    for (const k of [...KEYS, ...SKILL_KEYS]) {
      const h = CARD_HELP[k]
      expect(h.title.trim(), k).not.toBe('')
      expect(h.purpose.trim(), k).not.toBe('')
      expect(h.items.length, k).toBeGreaterThan(0)
      for (const it of h.items) {
        expect(it.name.trim(), `${k} name`).not.toBe('')
        expect(it.meaning.trim(), `${k}/${it.name} meaning`).not.toBe('')
      }
    }
  })

  it('有分數／評估的卡片都說明「資料不足」；有分數的數值都寫計算方式', () => {
    for (const k of ['collaboration_score', 'thinking', 'working', 'agent_collaboration', 'behavior_evolution', 'observability_coverage']) {
      const text = JSON.stringify(CARD_HELP[k])
      expect(text, k).toContain('資料不足')
    }
    for (const k of ['collaboration_score', 'thinking', 'working', 'agent_collaboration']) {
      expect(CARD_HELP[k].items.every((i) => !!i.calc), k).toBe(true)
    }
  })

  it('門檻與預設值寫入文案（與後端 scoring.py 預設一致）', () => {
    const thinking = JSON.stringify(CARD_HELP.thinking)
    expect(thinking).toContain('50%')
    expect(thinking).toContain('任務數 ≥ 5')
    expect(JSON.stringify(CARD_HELP.collaboration_score)).toMatch(/40.*60.*75/)
    expect(JSON.stringify(CARD_HELP.improvement_coach)).toContain('0.6')
    expect(JSON.stringify(CARD_HELP.behavior_evolution)).toContain('20 個百分點')
  })
})
