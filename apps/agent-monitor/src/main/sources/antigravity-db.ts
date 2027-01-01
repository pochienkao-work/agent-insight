// Antigravity 的 SQLite 資料：
//   conversations/<對話 UUID>.db 的 gen_metadata（每次模型生成一列，data 為 protobuf）→ model 與 token
//   conversation_summaries.db → 對話標題（title／preview），以及子 Agent 對話與主對話的關聯
//
// 欄位編號（plan antigravity-source-20261203 / step-001；token 語意為依數值型態推測，**未經官方或畫面比對驗證**）：
//   最外層 2（packed varint）＝本次生成產生的 step_index
//   1.19＝模型名稱；1.4.2＝未快取輸入；1.4.3＝輸出合計（＝1.4.9＋1.4.10）；1.4.5＝快取讀取
//   重試的嘗試列在 1.17，1.4 已是各次合計，所以只讀 1.4
// 解析不出來或欄位不符時一律留空（顯示「—」），不寫 0。
//
// 讀取方式：把 .db（與 -wal）複製到暫存目錄後開啟，讀完刪除；不在 Antigravity 的目錄產生或改動任何檔案。

import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { UsageRecord } from '../parser/transcript'

export interface Generation {
  /** 本次生成產生的 step_index */
  steps: number[]
  model?: string
  usage?: UsageRecord
}

export interface ConversationSummary {
  title?: string
  /** 沒有 title 的對話仍可能有 preview（單行文字；是摘要或首則提問未確認） */
  preview?: string
  parentSessionId?: string
  agentName?: string
}

/** retry：暫時性失敗（複製途中被改寫、檔案鎖定），下次掃描重讀；unsupported：格式不符，重讀也沒有用 */
export type GenerationResult = { ok: true; generations: Generation[] } | { ok: false; reason: 'retry' | 'unsupported' }

type Field = { no: number; wire: number; int?: number; bytes?: Buffer }

const MAX_TOKENS = 1e12

function varint(b: Buffer, pos: number): [number, number] {
  let result = 0
  let scale = 1
  for (let i = 0; i < 10; i++) {
    if (pos >= b.length) throw new Error('protobuf: 資料不完整')
    const c = b[pos++]
    result += (c & 0x7f) * scale
    if (!(c & 0x80)) return [result, pos]
    scale *= 128
  }
  throw new Error('protobuf: varint 過長')
}

function fields(b: Buffer): Field[] {
  const out: Field[] = []
  let pos = 0
  while (pos < b.length) {
    let key: number
    ;[key, pos] = varint(b, pos)
    const no = Math.floor(key / 8)
    const wire = key % 8
    if (no === 0) throw new Error('protobuf: 欄位編號錯誤')
    if (wire === 0) {
      let v: number
      ;[v, pos] = varint(b, pos)
      out.push({ no, wire, int: v })
    } else if (wire === 1 || wire === 5) {
      pos += wire === 1 ? 8 : 4
      if (pos > b.length) throw new Error('protobuf: 資料不完整')
      out.push({ no, wire })
    } else if (wire === 2) {
      let len: number
      ;[len, pos] = varint(b, pos)
      if (pos + len > b.length) throw new Error('protobuf: 長度超出範圍')
      out.push({ no, wire, bytes: b.subarray(pos, pos + len) })
      pos += len
    } else {
      throw new Error('protobuf: 不支援的型別')
    }
  }
  return out
}

const bytesOf = (f: Field[], no: number): Buffer | undefined => f.find((x) => x.no === no && x.wire === 2)?.bytes
const intOf = (f: Field[], no: number): number | undefined => f.find((x) => x.no === no && x.wire === 0)?.int

function packed(b: Buffer): number[] {
  const out: number[] = []
  let pos = 0
  while (pos < b.length) {
    let v: number
    ;[v, pos] = varint(b, pos)
    out.push(v)
  }
  return out
}

function usageOf(u: Field[]): UsageRecord | undefined {
  const input = intOf(u, 2)
  const output = intOf(u, 3)
  if (input === undefined && output === undefined) return undefined
  const cacheRead = intOf(u, 5) ?? 0
  // 已觀察到的不變式：輸出合計＝兩個細分欄位相加。不成立代表欄位語意可能已改版，不採用
  const parts = [intOf(u, 9), intOf(u, 10)]
  if (parts.some((p) => p !== undefined) && (parts[0] ?? 0) + (parts[1] ?? 0) !== (output ?? 0)) return undefined
  const values = [input ?? 0, output ?? 0, cacheRead]
  if (values.some((v) => v > MAX_TOKENS) || values.every((v) => v === 0)) return undefined
  return { inputTokens: values[0], outputTokens: values[1], cacheCreationTokens: 0, cacheReadTokens: values[2] }
}

/** 解析一列 gen_metadata.data；格式不符時回傳 undefined */
export function decodeGeneration(data: Uint8Array): Generation | undefined {
  try {
    const top = fields(Buffer.from(data))
    const stepBytes = bytesOf(top, 2)
    const innerBytes = bytesOf(top, 1)
    if (!stepBytes || !innerBytes) return undefined
    const inner = fields(innerBytes)
    const usageBytes = bytesOf(inner, 4)
    const model = bytesOf(inner, 19)?.toString('utf8')
    return {
      steps: packed(stepBytes),
      model: model && /^[\x21-\x7e]{1,100}$/.test(model) ? model : undefined,
      usage: usageBytes ? usageOf(fields(usageBytes)) : undefined
    }
  } catch {
    return undefined
  }
}

function withCopy<T>(dbPath: string, fn: (db: DatabaseSync) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'agentmonitor-ag-'))
  try {
    const copy = join(dir, basename(dbPath))
    copyFileSync(dbPath, copy)
    if (existsSync(`${dbPath}-wal`)) copyFileSync(`${dbPath}-wal`, `${copy}-wal`)
    const db = new DatabaseSync(copy)
    try {
      return fn(db)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

const isSchemaError = (e: unknown): boolean => /no such (table|column)/i.test((e as Error).message)

export function readGenerations(dbPath: string): GenerationResult {
  try {
    const rows = withCopy(dbPath, (db) => db.prepare('SELECT data FROM gen_metadata ORDER BY idx').all())
    const generations: Generation[] = []
    for (const r of rows) {
      const g = r.data instanceof Uint8Array ? decodeGeneration(r.data) : undefined
      if (g) generations.push(g)
    }
    return { ok: true, generations }
  } catch (e) {
    return { ok: false, reason: isSchemaError(e) ? 'unsupported' : 'retry' }
  }
}

const firstLine = (v: unknown): string | undefined => (typeof v === 'string' ? v.trim().split(/\r?\n/)[0].trim() || undefined : undefined)

/** 對話 UUID → 標題與主從關係。沒有摘要庫或讀不到時回傳空表（沒有標題、視為一般對話） */
export function readSummaries(summariesPath: string): Map<string, ConversationSummary> {
  const out = new Map<string, ConversationSummary>()
  if (!existsSync(summariesPath)) return out
  try {
    // 用 SELECT *：不同版本可能缺少其中幾個欄位
    const rows = withCopy(summariesPath, (db) => db.prepare('SELECT * FROM conversation_summaries').all())
    for (const r of rows) {
      const id = r.conversation_id ? String(r.conversation_id) : ''
      if (!id) continue
      const parent = r.parent_conversation_id ? String(r.parent_conversation_id) : ''
      out.set(id, {
        title: firstLine(r.title),
        preview: firstLine(r.preview),
        parentSessionId: parent && parent !== id ? parent : undefined,
        agentName: firstLine(r.agent_name)
      })
    }
  } catch {
    // 讀不到就當作沒有摘要資訊
  }
  return out
}
