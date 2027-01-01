import { describe, expect, it } from 'vitest'
import { fillHours, heatGrid, hourOfDayProfile, intensity, localDayKey, tokenSegments } from '../src/renderer/charts'
import { fmtCompact, fmtPercent, fmtUsd, projectName } from '../src/renderer/format'

describe('tokenSegments', () => {
  it('比例加總為 1，順序固定', () => {
    const s = tokenSegments({ input: 10, output: 20, cacheCreation: 30, cacheRead: 40, total: 100 })
    expect(s.map((x) => x.key)).toEqual(['input', 'output', 'cacheCreation', 'cacheRead'])
    expect(s.map((x) => x.ratio)).toEqual([0.1, 0.2, 0.3, 0.4])
    expect(s.reduce((a, x) => a + x.ratio, 0)).toBeCloseTo(1, 10)
  })

  it('總量為 0 時比例全為 0，不出現 NaN', () => {
    const s = tokenSegments({ input: 0, output: 0, cacheCreation: 0, cacheRead: 0, total: 0 })
    expect(s.every((x) => x.ratio === 0)).toBe(true)
  })
})

describe('fillHours', () => {
  const series = [
    { hour: '2026-03-02T00:00', messages: 2, prompts: 1, tokens: 12 },
    { hour: '2026-03-02T09:00', messages: 1, prompts: 0, tokens: 5 }
  ]

  it('補成 24 小時，沒有資料的整點為 0', () => {
    const bars = fillHours(series, '2026-03-02')
    expect(bars.length).toBe(24)
    expect(bars[0]).toMatchObject({ hour: 0, label: '00:00', value: 12, messages: 2, prompts: 1 })
    expect(bars[9].value).toBe(5)
    expect(bars[5].value).toBe(0)
    expect(bars.every((b) => !b.future)).toBe(true)
  })

  it('今日曲線只畫到現在，之後的整點標記為 future', () => {
    const now = new Date(2026, 2, 2, 14, 30)
    const bars = fillHours(series, '2026-03-02', now)
    expect(bars[14].future).toBe(false)
    expect(bars[15].future).toBe(true)
    expect(bars[23].future).toBe(true)
  })

  it('其他日期不套用「現在」', () => {
    const now = new Date(2026, 2, 5, 1, 0)
    expect(fillHours(series, '2026-03-02', now).every((b) => !b.future)).toBe(true)
  })

  it('localDayKey 使用本機日期', () => {
    expect(localDayKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })
})

describe('熱度圖', () => {
  const cells = [
    { dow: 1, hour: 9, messages: 4, tokens: 400 },
    { dow: 1, hour: 10, messages: 1, tokens: 100 },
    { dow: 6, hour: 23, messages: 2, tokens: 50 }
  ]

  it('7 × 24 矩陣，並取得最大值', () => {
    const g = heatGrid(cells, 'messages')
    expect(g.rows.length).toBe(7)
    expect(g.rows[0].length).toBe(24)
    expect(g.rows[1][9].value).toBe(4)
    expect(g.rows[6][23].value).toBe(2)
    expect(g.max).toBe(4)
    expect(heatGrid(cells, 'tokens').max).toBe(400)
  })

  it('空資料時最大值為 0', () => {
    expect(heatGrid([], 'messages').max).toBe(0)
  })

  it('強度介於 0 與 1，最大值為 1，沒有資料為 0', () => {
    expect(intensity(0, 10)).toBe(0)
    expect(intensity(10, 10)).toBe(1)
    expect(intensity(5, 0)).toBe(0)
    expect(intensity(1, 100)).toBeCloseTo(0.1, 5)
    expect(intensity(99999, 10)).toBe(1)
  })

  it('依一天中的小時加總多日資料', () => {
    const p = hourOfDayProfile([
      { dow: 1, hour: 9, messages: 4, tokens: 400 },
      { dow: 2, hour: 9, messages: 1, tokens: 100 }
    ])
    expect(p[9]).toMatchObject({ value: 500, messages: 5 })
    expect(p[0].value).toBe(0)
  })
})

describe('格式化', () => {
  it('大數字縮寫', () => {
    expect(fmtCompact(999)).toBe('999')
    expect(fmtCompact(1500)).toBe('1.5K')
    expect(fmtCompact(1_250_000)).toBe('1.25M')
    expect(fmtCompact(3_000_000_000)).toBe('3B')
  })

  it('金額與百分比', () => {
    expect(fmtUsd(0)).toBe('$0.00')
    expect(fmtUsd(12.345)).toBe('$12.35')
    expect(fmtUsd(0.01234)).toBe('$0.0123')
    expect(fmtPercent(0.5)).toBe('50%')
    expect(fmtPercent(0.025)).toBe('2.5%')
    expect(fmtPercent(0)).toBe('0%')
  })

  it('專案顯示名稱取工作目錄最後一段，沒有則用資料夾名稱', () => {
    expect(projectName({ displayPath: 'C:\\Develop\\AI\\agent-monitor', folderKey: 'c--x' })).toBe('agent-monitor')
    expect(projectName({ displayPath: '/home/u/app/', folderKey: 'k' })).toBe('app')
    expect(projectName({ displayPath: null, folderKey: 'c--Develop-x' })).toBe('c--Develop-x')
  })
})
