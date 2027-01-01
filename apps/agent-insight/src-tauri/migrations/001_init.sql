-- AgentInsight 初始 schema。時間一律為 UTC ISO 8601 文字（YYYY-MM-DDTHH:MM:SS.sssZ）。
-- NULL 代表缺資料，不以 0 代替。
CREATE TABLE project (
  id            INTEGER PRIMARY KEY,
  hostname      TEXT NOT NULL,
  os_user       TEXT NOT NULL,
  source        TEXT NOT NULL,
  folder_key    TEXT NOT NULL,
  display_path  TEXT,
  UNIQUE (hostname, os_user, source, folder_key)
);

CREATE TABLE session (
  session_id          TEXT PRIMARY KEY,
  project_id          INTEGER NOT NULL REFERENCES project (id),
  title               TEXT,
  title_origin        TEXT CHECK (title_origin IN ('ai', 'custom')),
  first_ts            TEXT,
  last_ts             TEXT,
  source              TEXT NOT NULL,
  is_subagent         INTEGER NOT NULL DEFAULT 0,
  parent_session_id   TEXT,
  agent_name          TEXT,
  -- 以下四欄僅存本機，不上報
  category            TEXT,
  category_confidence REAL,
  category_method     TEXT CHECK (category_method IN ('rule', 'manual')),
  category_locked     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX session_project_idx ON session (project_id);
CREATE INDEX session_last_ts_idx ON session (last_ts);

CREATE TABLE message (
  id              INTEGER PRIMARY KEY,
  session_id      TEXT NOT NULL REFERENCES session (session_id),
  external_id     TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  ts              TEXT NOT NULL,
  model           TEXT,
  skill           TEXT,
  request_id      TEXT,
  command         TEXT,
  sidechain       INTEGER NOT NULL DEFAULT 0,
  source          TEXT NOT NULL,
  -- 僅存本機：not_provided / captured / expired；NULL＝未開啟保存
  thinking_state  TEXT CHECK (thinking_state IN ('not_provided', 'captured', 'expired')),
  UNIQUE (session_id, external_id)
);
CREATE INDEX message_ts_idx ON message (ts);
CREATE INDEX message_session_ts_idx ON message (session_id, ts);

CREATE TABLE message_part (
  message_id  INTEGER NOT NULL REFERENCES message (id) ON DELETE CASCADE,
  line_uuid   TEXT NOT NULL,
  content     TEXT NOT NULL,
  UNIQUE (message_id, line_uuid)
);

CREATE VIRTUAL TABLE message_part_fts USING fts5 (content, content='message_part', content_rowid='rowid', tokenize='trigram');
CREATE TRIGGER message_part_ai AFTER INSERT ON message_part BEGIN
  INSERT INTO message_part_fts (rowid, content) VALUES (new.rowid, new.content);
END;
CREATE TRIGGER message_part_ad AFTER DELETE ON message_part BEGIN
  INSERT INTO message_part_fts (message_part_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
END;

CREATE TABLE usage (
  message_id             INTEGER PRIMARY KEY REFERENCES message (id) ON DELETE CASCADE,
  input_tokens           INTEGER NOT NULL,
  output_tokens          INTEGER NOT NULL,
  cache_creation_tokens  INTEGER NOT NULL,
  cache_read_tokens      INTEGER NOT NULL
);

CREATE TABLE tool_call (
  tool_use_id  TEXT PRIMARY KEY,
  message_id   INTEGER NOT NULL REFERENCES message (id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  file_path    TEXT,
  skill_name   TEXT,
  action_kind  TEXT CHECK (action_kind IN ('test', 'lint', 'build', 'commit')),
  input_text   TEXT CHECK (input_text IS NULL OR length(input_text) <= 2000)
);
CREATE INDEX tool_call_message_idx ON tool_call (message_id);

-- 僅存本機：工具執行結果與 Agent thinking（使用者開啟保存設定後才寫入）
CREATE TABLE tool_result (
  tool_use_id  TEXT PRIMARY KEY REFERENCES tool_call (tool_use_id) ON DELETE CASCADE,
  content      TEXT CHECK (content IS NULL OR length(content) <= 10000),
  truncated    INTEGER NOT NULL DEFAULT 0,
  is_error     INTEGER NOT NULL DEFAULT 0,
  captured_at  TEXT NOT NULL
);

CREATE TABLE thinking (
  message_id  INTEGER NOT NULL REFERENCES message (id) ON DELETE CASCADE,
  line_uuid   TEXT NOT NULL,
  content     TEXT CHECK (content IS NULL OR length(content) <= 10000),
  truncated   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (message_id, line_uuid)
);

-- 待上報佇列；dirty_at 改變代表送出期間資料又有更新，需重送
CREATE TABLE outbox (
  entity           TEXT NOT NULL CHECK (entity IN ('session', 'message')),
  entity_id        TEXT NOT NULL,
  dirty_seq        INTEGER NOT NULL,
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TEXT,
  last_error       TEXT,
  sent_at          TEXT,
  PRIMARY KEY (entity, entity_id)
);
CREATE INDEX outbox_pending_idx ON outbox (sent_at, next_attempt_at);

CREATE TABLE model_price_cache (
  model                 TEXT NOT NULL,
  input_per_mtok        REAL NOT NULL,
  output_per_mtok       REAL NOT NULL,
  cache_write_per_mtok  REAL NOT NULL,
  cache_read_per_mtok   REAL NOT NULL,
  currency              TEXT NOT NULL,
  effective_from        TEXT NOT NULL,
  PRIMARY KEY (model, effective_from)
);
CREATE TABLE model_alias_cache (
  model           TEXT NOT NULL,
  priced_as       TEXT,
  effective_from  TEXT NOT NULL,
  PRIMARY KEY (model, effective_from)
);

CREATE TABLE scan_state (
  file_path     TEXT PRIMARY KEY,
  source        TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL DEFAULT 0,
  byte_offset   INTEGER NOT NULL DEFAULT 0,
  stamp         INTEGER,
  last_scan_at  TEXT,
  last_error    TEXT
);

CREATE TABLE app_setting (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

CREATE TABLE retention_setting (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  detail_days  INTEGER NOT NULL DEFAULT 180 CHECK (detail_days BETWEEN 1 AND 3650)
);
INSERT INTO retention_setting (id) VALUES (1);
