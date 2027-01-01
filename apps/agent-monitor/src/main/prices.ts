import type pg from 'pg'
import type { ModelPrice, ModelPriceSummary, PriceInput } from '../shared/settings'

type Db = pg.Pool | pg.PoolClient

const MAX_PRICE = 1_000_000
/** 第一筆單價從最早的時間開始生效，才能涵蓋所有歷史資料；之後改價才以改價當下為起點 */
export const EPOCH = '1970-01-01T00:00:00.000Z'

export class ValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ValidationError'
  }
}

const toPrice = (r: any): ModelPrice => ({
  id: Number(r.id),
  model: r.model,
  inputPerMtok: Number(r.input_per_mtok),
  outputPerMtok: Number(r.output_per_mtok),
  cacheWritePerMtok: Number(r.cache_write_per_mtok),
  cacheReadPerMtok: Number(r.cache_read_per_mtok),
  effectiveFrom: new Date(r.effective_from).toISOString(),
  createdAt: new Date(r.created_at).toISOString()
})

export function validatePriceInput(input: PriceInput): PriceInput {
  const model = typeof input?.model === 'string' ? input.model.trim() : ''
  if (!model) throw new ValidationError('請輸入模型名稱')
  if (model.length > 200) throw new ValidationError('模型名稱過長')
  const fields: [keyof PriceInput, string][] = [
    ['inputPerMtok', '輸入'],
    ['outputPerMtok', '輸出'],
    ['cacheWritePerMtok', '快取寫入'],
    ['cacheReadPerMtok', '快取讀取']
  ]
  for (const [k, label] of fields) {
    const v = input[k] as unknown
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_PRICE) {
      throw new ValidationError(`${label}單價必須是 0 到 ${MAX_PRICE.toLocaleString()} 之間的數字`)
    }
  }
  return { ...input, model }
}

/**
 * 儲存某模型的單價。每次變更都新增一個版本（不覆蓋舊紀錄），所以改價後舊資料仍以舊價計算。
 * 與目前單價完全相同時不新增版本。
 */
export async function savePrice(db: Db, raw: PriceInput, now: Date = new Date()): Promise<ModelPrice> {
  const input = validatePriceInput(raw)
  const cur = await db.query(
    `SELECT * FROM model_price WHERE model = $1 ORDER BY effective_from DESC LIMIT 1`,
    [input.model]
  )
  const latest = cur.rows[0] as any | undefined
  if (
    latest &&
    Number(latest.input_per_mtok) === input.inputPerMtok &&
    Number(latest.output_per_mtok) === input.outputPerMtok &&
    Number(latest.cache_write_per_mtok) === input.cacheWritePerMtok &&
    Number(latest.cache_read_per_mtok) === input.cacheReadPerMtok
  ) {
    return toPrice(latest)
  }
  const effectiveFrom = latest ? now.toISOString() : EPOCH
  const r = await db.query(
    `INSERT INTO model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (model, effective_from) DO UPDATE SET
       input_per_mtok = excluded.input_per_mtok, output_per_mtok = excluded.output_per_mtok,
       cache_write_per_mtok = excluded.cache_write_per_mtok, cache_read_per_mtok = excluded.cache_read_per_mtok
     RETURNING *`,
    [input.model, input.inputPerMtok, input.outputPerMtok, input.cacheWritePerMtok, input.cacheReadPerMtok, effectiveFrom]
  )
  return toPrice(r.rows[0])
}

/** 所有出現過的模型（資料庫中有用量，或已設定單價），含單價歷史 */
export async function listPriceSummaries(db: Db): Promise<ModelPriceSummary[]> {
  const prices = await db.query(`SELECT * FROM model_price ORDER BY model, effective_from DESC`)
  const used = await db.query(
    `SELECT DISTINCT model FROM message WHERE model IS NOT NULL AND model <> '<synthetic>' AND role = 'assistant'`
  )
  const alias = await db.query(
    `SELECT DISTINCT ON (model) model, priced_as FROM model_alias WHERE effective_from <= now() ORDER BY model, effective_from DESC`
  )
  const pricedAs = new Map<string, string | null>(alias.rows.map((r) => [r.model, r.priced_as]))
  const byModel = new Map<string, ModelPrice[]>()
  for (const r of prices.rows) {
    const list = byModel.get(r.model) ?? []
    list.push(toPrice(r))
    byModel.set(r.model, list)
  }
  const usedSet = new Set<string>(used.rows.map((r) => r.model))
  const names = new Set<string>([...byModel.keys(), ...usedSet])
  return [...names]
    .sort((a, b) => a.localeCompare(b))
    .map((model) => {
      const history = byModel.get(model) ?? []
      return { model, current: history[0] ?? null, history, hasUsage: usedSet.has(model), pricedAs: history.length ? null : (pricedAs.get(model) ?? null) }
    })
}
