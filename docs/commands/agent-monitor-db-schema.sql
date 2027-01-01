-- agent-monitor 共用資料庫：schema 與資料表（由 docker 容器 agent-monitor-db 的現況轉出，PostgreSQL 17）
-- 結果等同 apps/agent-monitor/src/main/db/migrations/001~006 全部套用後的狀態。
--
-- 使用方式（先建好資料庫，再對該資料庫執行本檔）：
--   psql -h <host> -p <port> -U <admin> -d postgres -c "CREATE DATABASE agent_monitor"
--   psql -h <host> -p <port> -U <admin> -d agent_monitor -f agent-monitor-db-schema.sql
-- 或對本機 docker 容器：
--   docker exec -i agent-monitor-db psql -U cm_admin -d agent_monitor < agent-monitor-db-schema.sql
--
-- 可重複執行（IF NOT EXISTS / ON CONFLICT）。需要管理帳號（可 CREATE EXTENSION）。
-- 資料表放在 public schema（與 App 一致，App 不設定 search_path）。

BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- ───── migration 紀錄（App 啟動時依此判斷哪些 migration 已套用）─────
CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version    text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);

-- ───── 設定 ─────
CREATE TABLE IF NOT EXISTS public.app_setting (
    key        text NOT NULL,
    value      jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    scope      text NOT NULL DEFAULT 'global',   -- global＝共用；<電腦>/<帳號>＝個人設定
    CONSTRAINT app_setting_pkey PRIMARY KEY (scope, key)
);

-- ───── 專案 / 工作階段 ─────
CREATE TABLE IF NOT EXISTS public.project (
    id           bigserial PRIMARY KEY,
    folder_key   text NOT NULL,
    display_path text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    source       text NOT NULL DEFAULT 'claude-code',
    os_user      text NOT NULL,
    hostname     text NOT NULL,
    CONSTRAINT project_identity_key UNIQUE (hostname, os_user, source, folder_key)
);

CREATE TABLE IF NOT EXISTS public.session (
    session_id   text PRIMARY KEY,
    project_id   bigint NOT NULL REFERENCES public.project(id),
    title        text,
    first_ts     timestamptz,
    last_ts      timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    title_origin text,
    source       text NOT NULL DEFAULT 'claude-code',
    os_user      text NOT NULL,
    hostname     text NOT NULL,
    CONSTRAINT session_title_origin_check CHECK (title_origin = ANY (ARRAY['ai', 'custom']))
);
CREATE INDEX IF NOT EXISTS session_identity_idx ON public.session (hostname, os_user, source);
CREATE INDEX IF NOT EXISTS session_project_idx  ON public.session (project_id);

-- ───── 訊息 ─────
CREATE TABLE IF NOT EXISTS public.message (
    id          bigserial PRIMARY KEY,
    session_id  text NOT NULL REFERENCES public.session(session_id),
    external_id text NOT NULL,
    role        text NOT NULL,
    ts          timestamptz NOT NULL,
    model       text,
    skill       text,
    request_id  text,
    command     text,
    sidechain   boolean NOT NULL DEFAULT false,
    source      text NOT NULL DEFAULT 'claude-code',
    CONSTRAINT message_role_check CHECK (role = ANY (ARRAY['user', 'assistant'])),
    CONSTRAINT message_session_id_external_id_key UNIQUE (session_id, external_id)
);
CREATE INDEX IF NOT EXISTS message_model_idx      ON public.message (model);
CREATE INDEX IF NOT EXISTS message_session_ts_idx ON public.message (session_id, ts);
CREATE INDEX IF NOT EXISTS message_skill_idx      ON public.message (skill) WHERE skill IS NOT NULL;
CREATE INDEX IF NOT EXISTS message_ts_idx         ON public.message (ts);

CREATE TABLE IF NOT EXISTS public.message_part (
    message_id bigint NOT NULL REFERENCES public.message(id) ON DELETE CASCADE,
    line_uuid  text NOT NULL,
    content    text NOT NULL,
    seq        bigserial,
    CONSTRAINT message_part_pkey PRIMARY KEY (message_id, line_uuid)
);
CREATE INDEX IF NOT EXISTS message_part_content_trgm_idx ON public.message_part USING gin (content public.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS message_part_message_seq_idx  ON public.message_part (message_id, seq);

CREATE TABLE IF NOT EXISTS public.usage (
    message_id            bigint PRIMARY KEY REFERENCES public.message(id) ON DELETE CASCADE,
    input_tokens          bigint NOT NULL DEFAULT 0,
    output_tokens         bigint NOT NULL DEFAULT 0,
    cache_creation_tokens bigint NOT NULL DEFAULT 0,
    cache_read_tokens     bigint NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.tool_call (
    tool_use_id text PRIMARY KEY,
    message_id  bigint NOT NULL REFERENCES public.message(id) ON DELETE CASCADE,
    name        text NOT NULL,
    file_path   text,
    skill_name  text
);
CREATE INDEX IF NOT EXISTS tool_call_message_idx ON public.tool_call (message_id);
CREATE INDEX IF NOT EXISTS tool_call_name_idx    ON public.tool_call (name);

-- ───── 掃描進度 ─────
CREATE TABLE IF NOT EXISTS public.scan_state (
    file_path    text NOT NULL,
    size_bytes   bigint NOT NULL DEFAULT 0,
    byte_offset  bigint NOT NULL DEFAULT 0,
    mtime_ms     bigint,
    last_scan_at timestamptz,
    last_error   text,
    source       text NOT NULL DEFAULT 'claude-code',
    os_user      text NOT NULL,
    hostname     text NOT NULL,
    CONSTRAINT scan_state_pkey PRIMARY KEY (hostname, os_user, file_path)
);

-- ───── 模型單價 ─────
CREATE TABLE IF NOT EXISTS public.model_price (
    id                   bigserial PRIMARY KEY,
    model                text NOT NULL,
    input_per_mtok       numeric(14,6) NOT NULL CHECK (input_per_mtok >= 0),
    output_per_mtok      numeric(14,6) NOT NULL CHECK (output_per_mtok >= 0),
    cache_write_per_mtok numeric(14,6) NOT NULL CHECK (cache_write_per_mtok >= 0),
    cache_read_per_mtok  numeric(14,6) NOT NULL CHECK (cache_read_per_mtok >= 0),
    currency             text NOT NULL DEFAULT 'USD',
    effective_from       timestamptz NOT NULL,
    created_at           timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT model_price_model_effective_from_key UNIQUE (model, effective_from)
);

-- 標記 migration 001~006 已套用，避免 App 啟動時重跑 migration 而失敗
INSERT INTO public.schema_migrations (version) VALUES
    ('001_init'), ('002_session_title_origin'), ('003_message_part_seq'),
    ('004_identity_source'), ('005_default_prices'), ('006_claude_model_prices')
ON CONFLICT (version) DO NOTHING;

COMMIT;
