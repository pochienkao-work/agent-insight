import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentUser, sessionChecked } from '../src/app/session'
import AdminCoachTeamsView from '../src/app/views/AdminCoachTeamsView.vue'
import { ADMIN, USER, makeRouter, mockFetch, resetSession, type Handler } from './helpers'
import * as fx from './fixtures-admin'

const mounted: VueWrapper[] = []
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()))
beforeEach(() => {
  resetSession()
  currentUser.value = ADMIN
  sessionChecked.value = true
})

const team = (o = {}) => ({
  id: 1, name: '研發一組', description: '核心', isActive: true, createdAt: '2026-11-02T00:00:00+00:00',
  currentMembers: 1, totalMemberships: 2, ...o
})
const member = (o = {}) => ({
  id: 10, userId: 2, account: 'alice', displayName: 'Alice', subjectCode: 'U-3f9a1c07be',
  validFrom: '2026-01-01', validTo: null as string | null, isCurrent: true, ...o
})

const OK = (): Record<string, Handler> => ({
  'GET /api/admin/coach/teams': { body: [team()] },
  'GET /api/admin/users': { body: [fx.adminRow(), fx.adminUser()] },
  'GET /api/admin/coach/unmapped': {
    body: [{ hostname: 'HOST-Z', osUser: 'zed', sessions: 5, sources: ['claude-code', 'codex'], lastSeen: '2026-11-01T10:00:00Z' }]
  },
  'GET /api/admin/coach/access-log': {
    body: [
      { id: 2, at: '2026-11-02T10:00:00Z', actor: 'alice', action: 'subject.identity', allowed: false, subjectCode: 'U-aaaaaaaaaa', detail: {} },
      { id: 1, at: '2026-11-02T09:00:00Z', actor: 'admin', action: 'team.create', allowed: true, subjectCode: null, detail: {} }
    ]
  },
  'GET /api/admin/coach/teams/1/members': { body: { team: team(), members: [member({ id: 11, validFrom: '2026-04-01' }), member({ validTo: '2026-03-01', isCurrent: false })] } }
})

async function mountView(routes: Record<string, Handler>) {
  const f = mockFetch(routes)
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(AdminCoachTeamsView, { global: { plugins: [router] }, attachTo: document.body })
  mounted.push(w)
  await flushPromises()
  return { w, f }
}

describe('團隊與身分管理', () => {
  it('列出團隊、成員歷史、未對應與稽核；只顯示代號', async () => {
    const { w } = await mountView(OK())
    expect(w.findAll('[data-testid="team-table"] tbody tr')).toHaveLength(1)
    const rows = w.findAll('[data-testid="member-table"] tbody tr')
    expect(rows).toHaveLength(2) // 目前有效 + 已結束，歷史保留
    expect(rows[0].text()).toContain('U-3f9a1c07be')
    expect(rows[0].text()).toContain('目前有效')
    expect(rows[1].text()).toContain('已結束')
    expect(w.get('[data-testid="unmapped-table"]').text()).toContain('HOST-Z')
    const log = w.get('[data-testid="log-table"]').text()
    expect(log).toContain('拒絕')
    expect(log).toContain('U-aaaaaaaaaa')
    expect(log).toContain('檢視個人身分概況')
  })

  it('新增團隊：送出名稱與說明；空名稱不送出', async () => {
    const { w, f } = await mountView({ ...OK(), 'POST /api/admin/coach/teams': { status: 201, body: team({ id: 2, name: '新組' }) } })
    await w.get('[data-testid="team-create"]').trigger('submit')
    await w.get('[data-testid="team-form"]').trigger('submit')
    expect(w.get('[data-testid="action-error"]').text()).toContain('團隊名稱')
    expect(f.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    await w.get('[data-testid="team-name"]').setValue(' 新組 ')
    await w.get('[data-testid="team-desc"]').setValue('說明')
    await w.get('[data-testid="team-form"]').trigger('submit')
    await flushPromises()
    const post = f.calls.find((c) => c.method === 'POST')!
    expect(post.url).toBe('/api/admin/coach/teams')
    expect(post.body).toEqual({ name: '新組', description: '說明' })
    expect(w.get('[data-testid="notice"]').text()).toContain('新組')
  })

  it('加入成員與結束期間：呼叫對應 API', async () => {
    const { w, f } = await mountView({
      ...OK(),
      'POST /api/admin/coach/teams/1/members': { status: 201, body: { members: [] } },
      'POST /api/admin/coach/teams/1/members/11/end': { body: { members: [] } }
    })
    await w.get('[data-testid="member-user"]').setValue('2')
    await w.get('[data-testid="member-from"]').setValue('2026-05-01')
    await w.get('[data-testid="member-form"]').trigger('submit')
    await flushPromises()
    const add = f.calls.find((c) => c.method === 'POST' && c.url === '/api/admin/coach/teams/1/members')!
    expect(add.body).toEqual({ userId: 2, validFrom: '2026-05-01' })
    await w.get('[data-testid="member-end-date"]').setValue('2026-06-01')
    await w.get('[data-testid="member-end"]').trigger('click')
    await flushPromises()
    const end = f.calls.find((c) => c.url.endsWith('/members/11/end'))!
    expect(end.body).toEqual({ validTo: '2026-06-01' })
  })

  it('後端錯誤（例如重疊期間 409）顯示訊息', async () => {
    const { w } = await mountView({
      ...OK(),
      'POST /api/admin/coach/teams/1/members': { status: 409, body: { detail: '此使用者在該團隊於這個日期之後已有有效的成員期間，請先結束既有期間' } }
    })
    await w.get('[data-testid="member-user"]').setValue('2')
    await w.get('[data-testid="member-form"]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid="action-error"]').text()).toContain('已有有效的成員期間')
  })

  it('載入失敗顯示訊息', async () => {
    const { w } = await mountView({ 'GET /api/admin/coach/teams': { status: 500, body: { detail: '壞了' } } })
    expect(w.get('[data-testid="load-error"]').text()).toContain('壞了')
  })
})

describe('路由權限', () => {
  it('一般使用者不得進入團隊與身分管理', async () => {
    currentUser.value = USER
    mockFetch({})
    const router = makeRouter()
    await router.push('/admin/coach-teams')
    expect(router.currentRoute.value.name).toBe('today')
  })

  it('管理者可進入', async () => {
    mockFetch({})
    const router = makeRouter()
    await router.push('/admin/coach-teams')
    expect(router.currentRoute.value.name).toBe('admin-coach-teams')
  })
})
