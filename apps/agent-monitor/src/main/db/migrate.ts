import pg from 'pg'
import type { DbConfig } from '../config'
import { getIdentity, type Identity } from '../identity'

// 以 Vite 的 glob 在建置時把 SQL 檔打包進主程序
const files = import.meta.glob('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>

export interface Migration {
  version: string
  sql: string
}

export function listMigrations(): Migration[] {
  return Object.entries(files)
    .map(([path, sql]) => ({ version: path.split('/').pop()!.replace(/\.sql$/, ''), sql }))
    .sort((a, b) => a.version.localeCompare(b.version))
}

export interface MigrateResult {
  applied: string[]
  current: string[]
}

const ADVISORY_LOCK_KEY = 74_201_018

function adminClient(cfg: DbConfig, database: string): pg.Client {
  return new pg.Client({
    host: cfg.host,
    port: cfg.port,
    user: cfg.adminUser,
    password: cfg.adminPassword,
    database,
    connectionTimeoutMillis: 5000
  })
}

async function ensureDatabase(cfg: DbConfig): Promise<void> {
  const c = adminClient(cfg, 'postgres')
  await c.connect()
  try {
    const r = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [cfg.database])
    if (r.rowCount === 0) {
      const { rows } = await c.query('SELECT quote_ident($1) AS ident', [cfg.database])
      await c.query(`CREATE DATABASE ${rows[0].ident}`)
    }
  } finally {
    await c.end()
  }
}

/** 建立（或更新密碼的）專用低權限帳號：可登入，但不是超級使用者、不能建立資料庫或角色 */
async function ensureAppRole(c: pg.Client, cfg: DbConfig): Promise<void> {
  if (cfg.user === cfg.adminUser) return
  const { rows } = await c.query('SELECT quote_ident($1) AS ident, quote_literal($2) AS pw', [cfg.user, cfg.password])
  const { ident, pw } = rows[0]
  const exists = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [cfg.user])
  const attrs = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION'
  if (exists.rowCount === 0) await c.query(`CREATE ROLE ${ident} ${attrs} PASSWORD ${pw}`)
  else await c.query(`ALTER ROLE ${ident} ${attrs} PASSWORD ${pw}`)
}

/** 授與資料表的讀寫權限（不含 DDL）；每次 migration 後都重新套用，所以是冪等的 */
async function grantAppRole(c: pg.Client, cfg: DbConfig): Promise<void> {
  if (cfg.user === cfg.adminUser) return
  const { rows } = await c.query('SELECT quote_ident($1) AS role, quote_ident($2) AS db', [cfg.user, cfg.database])
  const { role, db } = rows[0]
  await c.query(`GRANT CONNECT ON DATABASE ${db} TO ${role}`)
  await c.query(`GRANT USAGE ON SCHEMA public TO ${role}`)
  await c.query(`REVOKE CREATE ON SCHEMA public FROM ${role}`)
  await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`)
  await c.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`)
  // migration 紀錄表只開放讀取
  await c.query(`REVOKE ALL ON TABLE schema_migrations FROM ${role}`)
  await c.query(`GRANT SELECT ON TABLE schema_migrations TO ${role}`)
  // 保存期限與模型對應由 AgentMonitorWeb 管理者維護：AgentMonitor 帳號只讀
  for (const table of ['retention_setting', 'model_alias']) {
    if (await exists(c, 'to_regclass', table)) await c.query(`REVOKE INSERT, UPDATE, DELETE ON TABLE ${table} FROM ${role}`)
  }
  for (const fn of ['reclassify_antigravity(text, text)', 'purge_tool_call_detail()']) {
    if (await exists(c, 'to_regprocedure', fn)) await c.query(`GRANT EXECUTE ON FUNCTION ${fn} TO ${role}`)
  }
}

async function exists(c: pg.Client, lookup: 'to_regclass' | 'to_regprocedure', name: string): Promise<boolean> {
  return (await c.query(`SELECT ${lookup}($1) IS NOT NULL AS ok`, [`public.${name}`])).rows[0].ok
}

/**
 * 以管理帳號套用尚未執行的 migration，並確保專用低權限帳號存在且具備必要權限。
 * 多個行程同時啟動時以 advisory lock 序列化。
 * identity 會以交易內設定值傳給 migration，用於既有資料補值（見 004）。
 */
export async function migrate(
  cfg: DbConfig,
  migrations: Migration[] = listMigrations(),
  identity: Identity = getIdentity()
): Promise<MigrateResult> {
  await ensureDatabase(cfg)
  const c = adminClient(cfg, cfg.database)
  await c.connect()
  const applied: string[] = []
  try {
    await c.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY])
    try {
      await c.query(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           version text PRIMARY KEY,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`
      )
      const done = new Set((await c.query('SELECT version FROM schema_migrations')).rows.map((r) => r.version))
      for (const m of migrations) {
        if (done.has(m.version)) continue
        await c.query('BEGIN')
        try {
          // 供 migration 把既有資料補成「目前使用者與這台電腦」（僅在本交易內有效）
          await c.query(`SELECT set_config('agentmonitor.os_user', $1, true), set_config('agentmonitor.hostname', $2, true)`, [
            identity.osUser,
            identity.hostname
          ])
          await c.query(m.sql)
          await c.query('INSERT INTO schema_migrations (version) VALUES ($1)', [m.version])
          await c.query('COMMIT')
          applied.push(m.version)
        } catch (e) {
          await c.query('ROLLBACK')
          throw new Error(`migration ${m.version} 失敗：${(e as Error).message}`)
        }
      }
      await ensureAppRole(c, cfg)
      await grantAppRole(c, cfg)
      const current = (await c.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map(
        (r) => r.version as string
      )
      return { applied, current }
    } finally {
      await c.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY])
    }
  } finally {
    await c.end()
  }
}
