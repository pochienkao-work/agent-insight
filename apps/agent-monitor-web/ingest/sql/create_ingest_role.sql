-- AgentInsight Ingest Service 專用的最小權限角色。可重複執行。
-- 前提：AgentMonitor 的 public migration 已套用到 009。密碼由環境變數提供，不寫在指令列或本檔。
-- 用法（以資料庫管理者執行，psql 15 以上）：
--   AMW_INGEST_DB_PASSWORD=<密碼> psql -v ON_ERROR_STOP=1 -d agent_monitor -f create_ingest_role.sql
\set ingest_password ''
\getenv ingest_password AMW_INGEST_DB_PASSWORD
SELECT length(:'ingest_password') < 12 AS too_short \gset
\if :too_short
  \echo 'AMW_INGEST_DB_PASSWORD 未設定或少於 12 個字元'
  DO $$ BEGIN RAISE EXCEPTION '缺少 AMW_INGEST_DB_PASSWORD'; END $$;
\endif

SELECT format('CREATE ROLE amw_ingest LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', :'ingest_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'amw_ingest') \gexec
SELECT format('ALTER ROLE amw_ingest PASSWORD %L', :'ingest_password') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO amw_ingest', current_database()) \gexec

GRANT USAGE ON SCHEMA public TO amw_ingest;
-- 不授與 DELETE、TRUNCATE、任何 DDL；不授與 web schema
GRANT SELECT, INSERT, UPDATE ON public.project, public.session, public.message, public.usage, public.tool_call TO amw_ingest;
GRANT SELECT, INSERT ON public.message_part TO amw_ingest;
GRANT USAGE ON SEQUENCE public.project_id_seq, public.message_id_seq, public.message_part_seq_seq TO amw_ingest;
GRANT SELECT ON public.model_price, public.model_alias, public.retention_setting TO amw_ingest;
