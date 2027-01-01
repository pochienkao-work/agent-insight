-- 多來源與身分（spec agent-multisource-20261019：FR-02、FR-03、FR-10）
-- 每筆資料帶「來源 Agent」與「Windows 使用者帳號＋電腦名稱」，共用資料庫以此區隔各人的資料。
-- 既有資料補成「目前這個使用者與這台電腦」：migrate() 於交易內以 set_config 傳入 agentmonitor.os_user / agentmonitor.hostname。

ALTER TABLE project ADD COLUMN source text NOT NULL DEFAULT 'claude-code';
ALTER TABLE project ADD COLUMN os_user text;
ALTER TABLE project ADD COLUMN hostname text;

ALTER TABLE session ADD COLUMN source text NOT NULL DEFAULT 'claude-code';
ALTER TABLE session ADD COLUMN os_user text;
ALTER TABLE session ADD COLUMN hostname text;

ALTER TABLE scan_state ADD COLUMN source text NOT NULL DEFAULT 'claude-code';
ALTER TABLE scan_state ADD COLUMN os_user text;
ALTER TABLE scan_state ADD COLUMN hostname text;

-- 補值：既有資料屬於目前使用者與這台電腦
UPDATE project SET os_user = current_setting('agentmonitor.os_user'), hostname = current_setting('agentmonitor.hostname');
UPDATE session SET os_user = current_setting('agentmonitor.os_user'), hostname = current_setting('agentmonitor.hostname');
UPDATE scan_state SET os_user = current_setting('agentmonitor.os_user'), hostname = current_setting('agentmonitor.hostname');

ALTER TABLE project ALTER COLUMN os_user SET NOT NULL, ALTER COLUMN hostname SET NOT NULL;
ALTER TABLE session ALTER COLUMN os_user SET NOT NULL, ALTER COLUMN hostname SET NOT NULL;
ALTER TABLE scan_state ALTER COLUMN os_user SET NOT NULL, ALTER COLUMN hostname SET NOT NULL;

-- 唯一鍵納入身分與來源：不同電腦／使用者的相同路徑不會互相覆蓋
ALTER TABLE project DROP CONSTRAINT project_folder_key_key;
ALTER TABLE project ADD CONSTRAINT project_identity_key UNIQUE (hostname, os_user, source, folder_key);

ALTER TABLE scan_state DROP CONSTRAINT scan_state_pkey;
ALTER TABLE scan_state ADD CONSTRAINT scan_state_pkey PRIMARY KEY (hostname, os_user, file_path);

CREATE INDEX session_identity_idx ON session (hostname, os_user, source);

-- app_setting 加範圍：global＝所有人共用；<電腦>/<帳號>＝個人設定（掃描基準線、掃描間隔）
ALTER TABLE app_setting ADD COLUMN scope text NOT NULL DEFAULT 'global';
ALTER TABLE app_setting DROP CONSTRAINT app_setting_pkey;
ALTER TABLE app_setting ADD CONSTRAINT app_setting_pkey PRIMARY KEY (scope, key);
UPDATE app_setting
   SET scope = current_setting('agentmonitor.hostname') || '/' || current_setting('agentmonitor.os_user')
 WHERE key IN ('scan.baselineDoneAt', 'scan.intervalMinutes');
