import type pg from 'pg'
import { personalScope } from './identity'

type Db = pg.Pool | pg.PoolClient

/** 'global'＝所有使用者共用；其餘為個人範圍（<電腦>/<帳號>） */
export const GLOBAL_SCOPE = 'global'

export async function getSetting<T = unknown>(db: Db, key: string, scope: string = personalScope()): Promise<T | undefined> {
  const r = await db.query('SELECT value FROM app_setting WHERE scope = $1 AND key = $2', [scope, key])
  return r.rows[0]?.value as T | undefined
}

export async function setSetting(db: Db, key: string, value: unknown, scope: string = personalScope()): Promise<void> {
  await db.query(
    `INSERT INTO app_setting (scope, key, value) VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (scope, key) DO UPDATE SET value = excluded.value, updated_at = now()`,
    [scope, key, JSON.stringify(value)]
  )
}

/** 以下設定預設都屬於個人範圍（每位使用者在每台電腦各一份） */
export const SETTING_KEYS = {
  /** 第一次掃描時已為既有檔案建立基準線的時間（ISO 字串） */
  baselineDoneAt: 'scan.baselineDoneAt',
  /** 使用者設定的掃描間隔（分鐘），優先於設定檔 */
  intervalMinutes: 'scan.intervalMinutes',
  /** 本機本帳號開始記錄指令與參數的時間（ISO 字串）；早於此時間的工具呼叫一律不寫參數 */
  detailEnabledAt: 'detail.enabledAt',
  /** 管理者密碼的 scrypt 雜湊（全域範圍，使用 GLOBAL_SCOPE 存取）；沒有紀錄代表使用預設密碼 */
  adminPasswordHash: 'admin.passwordHash'
} as const
