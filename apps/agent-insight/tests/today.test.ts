// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import TodayView from '../src/views/TodayView.vue'

const tokens = { input: 100, output: 50, cacheCreation: 0, cacheRead: 0, total: 150, messages: 1, costUsd: 0, unpricedMessages: 1, costAvailable: false, costIncomplete: true }

describe('今日總覽', () => {
  it('缺單價時費用顯示「—」而不是 $0', async () => {
    window.api = {
      onDataChanged: vi.fn(() => () => {}),
      onGate: vi.fn(() => () => {}),
      getOverview: vi.fn(async () => ({
        ok: true,
        data: {
          generatedAt: '2026-12-31T00:00:00.000Z', timezone: '本機時間', tokens,
          bySource: [{ source: 'claude-code', ...tokens, prompts: 1, sessions: 1, hasTokens: true }],
          noTokenSources: [], topProjects: [], hourly: [], recentSessions: [],
          skills: { totalMessages: 0, rows: [], invocations: [], concept: 'skill', basis: 'attribution', tools: [] }
        }
      }))
    } as never
    const w = mount(TodayView, { global: { stubs: ['router-link'] } })
    await flushPromises()
    expect(w.text()).toContain('Est. cost today—')
    expect(w.text()).not.toContain('$0')
    expect(w.text()).toContain('no price set')
    w.unmount()
  })
})
