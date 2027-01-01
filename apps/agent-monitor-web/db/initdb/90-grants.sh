#!/bin/bash
# 所有資料（含示範資料）載入完成後，對 public 的 AgentMonitor 資料表授與唯讀權限（另有單價、模型對應、保存期限的最小寫入）。
set -euo pipefail
psql -v ON_ERROR_STOP=1 -q --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v app_user="$AMW_DB_USER" <<'SQL'
SELECT format('GRANT SELECT ON ALL TABLES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_user') \gexec
-- 唯讀以外僅有的例外：管理者維護單價、模型對應與保存期限（只新增版本，不改不刪），以及到期清除函式
SELECT format('GRANT INSERT ON public.model_price, public.model_alias TO %I', :'app_user') \gexec
SELECT format('GRANT USAGE ON SEQUENCE public.model_price_id_seq, public.model_alias_id_seq TO %I', :'app_user') \gexec
SELECT format('GRANT UPDATE ON public.retention_setting TO %I', :'app_user') \gexec
SELECT format('GRANT EXECUTE ON FUNCTION public.purge_tool_call_detail() TO %I', :'app_user') \gexec
SQL
echo "[init] 完成：已授與 $AMW_DB_USER 對 public 的權限（唯讀；單價、模型對應、保存期限為最小寫入）"
