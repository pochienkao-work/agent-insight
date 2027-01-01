import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, buildQuery, detailMessage, errorMessage, setUnauthorizedHandler } from '../src/app/api'
import { mockFetch } from './helpers'

describe('buildQuery', () => {
  it('略過空值並編碼', () => {
    expect(buildQuery({ a: 1, b: undefined, c: null, d: '', e: '中 文', f: false })).toBe('?a=1&e=%E4%B8%AD+%E6%96%87&f=false')
    expect(buildQuery({})).toBe('')
    expect(buildQuery()).toBe('')
  })
})

describe('detailMessage', () => {
  it('字串、陣列與預設訊息', () => {
    expect(detailMessage(400, { detail: '帳號已存在' })).toBe('帳號已存在')
    expect(detailMessage(422, { detail: [{ msg: 'x' }] })).toContain('輸入內容不正確')
    expect(detailMessage(401, null)).toBe('請先登入')
    expect(detailMessage(403, {})).toBe('沒有權限執行此操作')
    expect(detailMessage(404, {})).toBe('找不到資料')
    expect(detailMessage(500, {})).toContain('500')
  })
})

describe('api', () => {
  beforeEach(() => setUnauthorizedHandler(null))

  it('成功回傳 JSON，POST 帶 JSON 本文與 Content-Type', async () => {
    const { calls } = mockFetch({ 'POST /api/x': { body: { ok: true } } })
    expect(await api('/x', { method: 'POST', body: { a: 1 } })).toEqual({ ok: true })
    expect(calls[0].body).toEqual({ a: 1 })
  })

  it('查詢參數附加在網址', async () => {
    const { calls } = mockFetch({ 'GET /api/data/sessions': { body: [] } })
    await api('/data/sessions', { query: { range: '7d', limit: 5, source: undefined } })
    expect(calls[0].url).toBe('/api/data/sessions?range=7d&limit=5')
  })

  it('204 回傳 undefined', async () => {
    mockFetch({ 'DELETE /api/admin/users/1': { status: 204 } })
    expect(await api('/admin/users/1', { method: 'DELETE' })).toBeUndefined()
  })

  it('錯誤丟出帶狀態碼與中文訊息的 ApiError', async () => {
    mockFetch({ 'GET /api/x': { status: 409, body: { detail: '此帳號已存在' } } })
    await expect(api('/x')).rejects.toMatchObject({ status: 409, message: '此帳號已存在' })
  })

  it('401 觸發全域處理；skipUnauthorized 則不觸發', async () => {
    const handler = vi.fn()
    setUnauthorizedHandler(handler)
    mockFetch({ 'GET /api/x': { status: 401, body: { detail: '登入已失效' } } })
    await expect(api('/x')).rejects.toBeInstanceOf(ApiError)
    expect(handler).toHaveBeenCalledTimes(1)
    await expect(api('/x', { skipUnauthorized: true })).rejects.toBeInstanceOf(ApiError)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('網路錯誤轉成可讀訊息', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    await expect(api('/x')).rejects.toMatchObject({ status: 0, message: expect.stringContaining('無法連線') })
  })

  it('沒有 JSON 內容的錯誤回應也有預設訊息', async () => {
    mockFetch({ 'GET /api/x': { status: 500 } })
    await expect(api('/x')).rejects.toMatchObject({ status: 500 })
  })

  it('errorMessage', () => {
    expect(errorMessage(new Error('a'))).toBe('a')
    expect(errorMessage('b')).toBe('b')
  })
})
