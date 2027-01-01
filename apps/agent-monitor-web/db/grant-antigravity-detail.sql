-- 既有部署手動授權（plan antigravity-source-20261203 / step-002）。
-- 前提：已由 AgentMonitor 管理者把 public schema 升級到 009_tool_detail_and_pricing。
-- 由資料庫管理者執行，app_user 為 Web 的資料庫角色（AMW_DB_USER）：
--   psql -v ON_ERROR_STOP=1 -U <管理帳號> -d agent_monitor -v app_user=amw_app -f grant-antigravity-detail.sql
-- 只授與：讀取新資料表、新增單價與模型對應版本、調整保存期限、執行到期清除。可重複執行。
SELECT format('GRANT SELECT ON public.model_alias, public.retention_setting TO %I', :'app_user') \gexec
SELECT format('GRANT INSERT ON public.model_price, public.model_alias TO %I', :'app_user') \gexec
SELECT format('GRANT USAGE ON SEQUENCE public.model_price_id_seq, public.model_alias_id_seq TO %I', :'app_user') \gexec
SELECT format('GRANT UPDATE ON public.retention_setting TO %I', :'app_user') \gexec
SELECT format('GRANT EXECUTE ON FUNCTION public.purge_tool_call_detail() TO %I', :'app_user') \gexec
