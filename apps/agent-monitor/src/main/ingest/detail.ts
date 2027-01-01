// 指令與參數的記錄範圍：不回補（啟用時間點之前不寫），超過保存期限的也不寫（重新匯入不會把清掉的寫回來）。
import type pg from 'pg'
import { personalScope, type Identity } from '../identity'
import { SETTING_KEYS } from '../settings'

type Db = pg.Pool | pg.PoolClient | pg.Client

/** 啟用時間點：每台電腦／帳號第一次執行時記下，之後不變 */
export async function ensureDetailEnabledAt(db: Db, identity: Identity): Promise<void> {
  await db.query(
    `INSERT INTO app_setting (scope, key, value) VALUES ($1, $2, to_jsonb($3::text)) ON CONFLICT (scope, key) DO NOTHING`,
    [personalScope(identity), SETTING_KEYS.detailEnabledAt, new Date().toISOString()]
  )
}

/** 訊息時間晚於回傳值（毫秒）的工具呼叫才可以寫入指令與參數 */
export async function detailCutoffMs(db: Db, identity: Identity): Promise<number> {
  await ensureDetailEnabledAt(db, identity)
  const r = await db.query(
    `SELECT s.value #>> '{}' AS enabled_at,
            now() - make_interval(days => (SELECT detail_days FROM retention_setting WHERE id = 1)) AS expired_before
     FROM app_setting s WHERE s.scope = $1 AND s.key = $2`,
    [personalScope(identity), SETTING_KEYS.detailEnabledAt]
  )
  const row = r.rows[0]
  const enabled = Date.parse(row?.enabled_at ?? '')
  // 讀不到啟用時間就不寫
  if (Number.isNaN(enabled)) return Number.POSITIVE_INFINITY
  const expired = row.expired_before ? new Date(row.expired_before).getTime() : Number.NEGATIVE_INFINITY
  return Math.max(enabled, expired)
}
