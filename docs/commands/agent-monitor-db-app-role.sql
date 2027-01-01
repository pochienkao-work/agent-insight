-- agent-monitor 專用低權限帳號（對應 App 的 grantAppRole）：只能讀寫資料，不能 DDL。
-- 需先執行 agent-monitor-db-schema.sql。請先改掉下方密碼；可重複執行。
--   docker exec -i agent-monitor-db psql -U cm_admin -d agent_monitor < agent-monitor-db-app-role.sql

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cm_app') THEN
    CREATE ROLE cm_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD 'change-me';
  END IF;
END $$;

GRANT CONNECT ON DATABASE agent_monitor TO cm_app;
GRANT USAGE ON SCHEMA public TO cm_app;
REVOKE CREATE ON SCHEMA public FROM cm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cm_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cm_app;
-- migration 紀錄表只開放讀取
REVOKE ALL ON TABLE public.schema_migrations FROM cm_app;
GRANT SELECT ON TABLE public.schema_migrations TO cm_app;
