-- Antigravity 獨立來源與子 Agent 對話（plan antigravity-source-20261203 / step-002）。
-- 1. session 增加父對話與子 Agent 標記（純新增欄位，舊資料為「非子 Agent」）。
-- 2. 把過去寫在 gemini 底下的 Antigravity 紀錄改歸屬為 antigravity。
--    寫成可重複執行的函式：共用資料庫上仍有舊版 AgentMonitor 時，新版掃描會再呼叫一次。

ALTER TABLE session ADD COLUMN parent_session_id text;
ALTER TABLE session ADD COLUMN is_subagent boolean NOT NULL DEFAULT false;
ALTER TABLE session ADD COLUMN agent_name text;
CREATE INDEX session_parent_idx ON session (parent_session_id) WHERE parent_session_id IS NOT NULL;

-- 判定條件：source = 'gemini' 的 session，訊息 external_id 全部是 Antigravity 的 step-N。
-- Gemini CLI 的訊息 id 不是這個格式，不會被改動。參數為 NULL 代表所有電腦／帳號。回傳改歸屬的 session 數。
CREATE FUNCTION reclassify_antigravity(p_hostname text DEFAULT NULL, p_os_user text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  targets text[];
  moved integer;
BEGIN
  SELECT coalesce(array_agg(s.session_id), '{}') INTO targets
    FROM session s
   WHERE s.source = 'gemini'
     AND (p_hostname IS NULL OR s.hostname = p_hostname)
     AND (p_os_user IS NULL OR s.os_user = p_os_user)
     AND EXISTS (SELECT 1 FROM message m WHERE m.session_id = s.session_id AND m.external_id ~ '^step-[0-9]+$')
     AND NOT EXISTS (SELECT 1 FROM message m WHERE m.session_id = s.session_id AND m.external_id !~ '^step-[0-9]+$');

  -- 專案唯一鍵含來源：先建立（或併入既有的）antigravity 專案，再搬 session
  INSERT INTO project (folder_key, display_path, source, os_user, hostname)
  SELECT p.folder_key, p.display_path, 'antigravity', p.os_user, p.hostname
    FROM project p
   WHERE p.id IN (SELECT s.project_id FROM session s WHERE s.session_id = ANY (targets))
     AND p.source = 'gemini'
  ON CONFLICT (hostname, os_user, source, folder_key)
  DO UPDATE SET display_path = COALESCE(project.display_path, excluded.display_path);

  UPDATE session s SET source = 'antigravity', project_id = n.id
    FROM project o, project n
   WHERE s.session_id = ANY (targets) AND o.id = s.project_id
     AND n.source = 'antigravity' AND n.hostname = o.hostname AND n.os_user = o.os_user AND n.folder_key = o.folder_key;
  GET DIAGNOSTICS moved = ROW_COUNT;

  -- 含舊版用戶端事後追加到已改歸屬 session 的訊息
  UPDATE message m SET source = 'antigravity'
    FROM session s
   WHERE m.session_id = s.session_id AND s.source = 'antigravity' AND m.source = 'gemini'
     AND (p_hostname IS NULL OR s.hostname = p_hostname)
     AND (p_os_user IS NULL OR s.os_user = p_os_user);

  -- 掃描進度一併改歸屬；清除 mtime，讓新版重讀一次以補 model／token（不會匯入尚未匯入的歷史）
  UPDATE scan_state SET source = 'antigravity', mtime_ms = NULL
   WHERE source = 'gemini'
     AND file_path ~ 'brain[\\/][^\\/]+[\\/]\.system_generated[\\/]logs[\\/]transcript(_full)?\.jsonl$'
     AND (p_hostname IS NULL OR hostname = p_hostname)
     AND (p_os_user IS NULL OR os_user = p_os_user);

  -- 搬空的 gemini 專案列（沒有任何 session）移除；只刪有對應 antigravity 專案者
  DELETE FROM project g
   WHERE g.source = 'gemini'
     AND (p_hostname IS NULL OR g.hostname = p_hostname)
     AND (p_os_user IS NULL OR g.os_user = p_os_user)
     AND NOT EXISTS (SELECT 1 FROM session s WHERE s.project_id = g.id)
     AND EXISTS (SELECT 1 FROM project a WHERE a.source = 'antigravity' AND a.hostname = g.hostname
                   AND a.os_user = g.os_user AND a.folder_key = g.folder_key);

  RETURN moved;
END
$$;
REVOKE ALL ON FUNCTION reclassify_antigravity(text, text) FROM PUBLIC;

SELECT reclassify_antigravity();

-- 掃描基準線沿用原本 gemini 的時間：否則升級後第一次掃描會把新出現的 Antigravity 對話當成「既有檔案」而略過
INSERT INTO app_setting (scope, key, value)
SELECT scope, 'scan.baselineDoneAt.antigravity', value FROM app_setting WHERE key = 'scan.baselineDoneAt.gemini'
ON CONFLICT (scope, key) DO NOTHING;
