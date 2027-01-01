-- AgentMonitor 初始 schema（spec v1.1 第 7 章）
-- 不預留 Embedding 相關欄位（使用者決定本期不做）。
-- 時間一律為 timestamptz（UTC 儲存，顯示時轉本機時區）。

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 專案：以 ~/.claude/projects 底下的資料夾為單位（使用者決定）
CREATE TABLE project (
  id            bigserial PRIMARY KEY,
  folder_key    text NOT NULL UNIQUE,
  -- 第一次看到的工作目錄，僅供顯示（同一資料夾內可能出現多個不同 cwd）
  display_path  text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- 一次對話。session_id 直接取自 transcript 的 sessionId（subagent 的 sessionId 等於其父 session）
CREATE TABLE session (
  session_id  text PRIMARY KEY,
  project_id  bigint NOT NULL REFERENCES project (id),
  title       text,
  first_ts    timestamptz,
  last_ts     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX session_project_idx ON session (project_id);

-- 訊息：assistant 為一則 API 訊息（external_id = message.id），user 為一則提問（external_id = 該行 uuid）。
-- (session_id, external_id) 即去重鍵：同一則 assistant 訊息會被 transcript 拆成多行寫入。
CREATE TABLE message (
  id           bigserial PRIMARY KEY,
  session_id   text NOT NULL REFERENCES session (session_id),
  external_id  text NOT NULL,
  role         text NOT NULL CHECK (role IN ('user', 'assistant')),
  ts           timestamptz NOT NULL,
  model        text,
  -- 產生該回應時啟用的 SKILL（transcript 的 attributionSkill）
  skill        text,
  request_id   text,
  -- 使用者以斜線指令觸發時的指令名稱（不含斜線）
  command      text,
  -- subagent 產生的訊息
  sidechain    boolean NOT NULL DEFAULT false,
  -- 多來源擴充點（FR-10）。本期固定為 claude-code
  source       text NOT NULL DEFAULT 'claude-code',
  UNIQUE (session_id, external_id)
);
CREATE INDEX message_ts_idx ON message (ts);
CREATE INDEX message_session_ts_idx ON message (session_id, ts);
CREATE INDEX message_model_idx ON message (model);
CREATE INDEX message_skill_idx ON message (skill) WHERE skill IS NOT NULL;

-- 訊息全文。以 transcript 行的 uuid 為鍵，重複匯入同一行不會重複（冪等）。
CREATE TABLE message_part (
  message_id  bigint NOT NULL REFERENCES message (id) ON DELETE CASCADE,
  line_uuid   text NOT NULL,
  content     text NOT NULL,
  PRIMARY KEY (message_id, line_uuid)
);
-- 關鍵字搜尋（FR-07）：pg_trgm 對中文也有效
CREATE INDEX message_part_content_trgm_idx ON message_part USING gin (content gin_trgm_ops);

-- token 用量：每則 assistant 訊息只有一筆
CREATE TABLE usage (
  message_id             bigint PRIMARY KEY REFERENCES message (id) ON DELETE CASCADE,
  input_tokens           bigint NOT NULL DEFAULT 0,
  output_tokens          bigint NOT NULL DEFAULT 0,
  cache_creation_tokens  bigint NOT NULL DEFAULT 0,
  cache_read_tokens      bigint NOT NULL DEFAULT 0
);

-- 工具呼叫：用於 SKILL 工具統計與 session 檔案變更推算（FR-05、FR-08）。
-- 只保存工具名稱，以及檔案變更類工具的 file_path；不保存工具輸入內容。
CREATE TABLE tool_call (
  tool_use_id  text PRIMARY KEY,
  message_id   bigint NOT NULL REFERENCES message (id) ON DELETE CASCADE,
  name         text NOT NULL,
  file_path    text,
  skill_name   text
);
CREATE INDEX tool_call_message_idx ON tool_call (message_id);
CREATE INDEX tool_call_name_idx ON tool_call (name);

-- 模型單價（每百萬 token）。每次改價新增一筆，保留歷史版本（FR-12）。
-- 計價時，取 effective_from <= 訊息時間 的最新一筆。
CREATE TABLE model_price (
  id                   bigserial PRIMARY KEY,
  model                text NOT NULL,
  input_per_mtok       numeric(14, 6) NOT NULL CHECK (input_per_mtok >= 0),
  output_per_mtok      numeric(14, 6) NOT NULL CHECK (output_per_mtok >= 0),
  cache_write_per_mtok numeric(14, 6) NOT NULL CHECK (cache_write_per_mtok >= 0),
  cache_read_per_mtok  numeric(14, 6) NOT NULL CHECK (cache_read_per_mtok >= 0),
  currency             text NOT NULL DEFAULT 'USD',
  effective_from       timestamptz NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (model, effective_from)
);

CREATE TABLE app_setting (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- 每個 transcript 檔案的處理進度（增量掃描用）
CREATE TABLE scan_state (
  file_path     text PRIMARY KEY,
  size_bytes    bigint NOT NULL DEFAULT 0,
  byte_offset   bigint NOT NULL DEFAULT 0,
  mtime_ms      bigint,
  last_scan_at  timestamptz,
  last_error    text
);
