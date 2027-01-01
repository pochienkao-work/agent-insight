-- Agent Coaching 分析批次與 Coverage（P0）。
-- 規格 agent-coach-20261102：FR-002（Observability Coverage）、FR-003（Skill 三態）、FR-005（分析批次，可重現）。
-- 由 app.migrate 在 web schema 內執行；只新增 Web 自己的資料表，不更動 public（AgentMonitor）。

-- 規則集版本（FR-102 的版本機制；本步驟只放參數，行為規則於 step-004 加入）。
-- 一個版本一旦被 coach_run 使用就不可修改內容（由應用層保證：要改請新增版本）。
CREATE TABLE coach_rule_set (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  version    integer     NOT NULL UNIQUE CHECK (version > 0),
  name       text        NOT NULL DEFAULT '',
  params     jsonb       NOT NULL DEFAULT '{}'::jsonb,   -- 例如 coverage 門檻、最少任務數
  rules      jsonb       NOT NULL DEFAULT '[]'::jsonb,   -- step-004 起放各 behavior 的偵測規則與 detection_mode
  is_active  boolean     NOT NULL DEFAULT false,
  created_by text        NOT NULL DEFAULT 'system',
  created_at timestamptz NOT NULL DEFAULT now()
);
-- 同時只能有一個啟用版本
CREATE UNIQUE INDEX coach_rule_set_active_key ON coach_rule_set ((true)) WHERE is_active;

-- 初始規則集 v1：只有參數（spec §6.3 暫行值，待試跑校準），尚無行為規則。
INSERT INTO coach_rule_set (version, name, params, is_active)
VALUES (
  1,
  'v1 初始（僅 coverage 參數）',
  '{"coverage_threshold": 0.5, "min_tasks": 5}'::jsonb,
  true
);

-- 分析批次（FR-005）。一次批次 = 一個資料期間 × 一個規則版本。
-- 結果表以 run_id 關聯；同（期間, 規則版本）重跑成功後，舊的成功批次其結果列會被清除並標記 superseded，
-- 因此「目前結果」永遠是最新一次成功批次，歷史批次紀錄（狀態、耗時、錯誤）保留。
CREATE TABLE coach_run (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trigger      text        NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  triggered_by text        NOT NULL DEFAULT 'system',      -- 帳號文字（使用者刪除後仍可讀）
  period_from  timestamptz NOT NULL,
  period_to    timestamptz NOT NULL,
  rule_set_id  bigint      NOT NULL REFERENCES coach_rule_set (id),
  status       text        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed', 'superseded')),
  error        text,
  stats        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  duration_ms  integer,
  rerun_of     bigint      REFERENCES coach_run (id),
  CONSTRAINT coach_run_period CHECK (period_to > period_from)
);
CREATE INDEX coach_run_started_idx ON coach_run (started_at DESC);
CREATE INDEX coach_run_key_idx ON coach_run (period_from, period_to, rule_set_id, status);

-- 任務（暫等於 Session，D11）。旗標由 DB 欄位確定性計算（feasibility-matrix §5）。
-- task_category 於 step-004（FR-106）填入。user_id 為 Web 使用者（FR-006 合併後的評分單位）。
CREATE TABLE coach_task (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id              bigint      NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id             bigint      NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  source              text        NOT NULL,
  session_id          text        NOT NULL,
  started_at          timestamptz,
  ended_at            timestamptz,
  user_turns          integer     NOT NULL DEFAULT 0,
  assistant_msgs      integer     NOT NULL DEFAULT 0,
  assistant_text_msgs integer     NOT NULL DEFAULT 0,
  tool_calls          integer     NOT NULL DEFAULT 0,
  file_tool_calls     integer     NOT NULL DEFAULT 0,
  f_user              boolean     NOT NULL,
  f_multi             boolean     NOT NULL,
  f_asst              boolean     NOT NULL,
  f_tool              boolean     NOT NULL,
  f_file              boolean     NOT NULL,
  f_model             boolean     NOT NULL,
  task_category       text,
  category_confidence numeric(4,3),
  CONSTRAINT coach_task_run_session_key UNIQUE (run_id, session_id)
);
CREATE INDEX coach_task_user_idx ON coach_task (run_id, user_id, source);

-- Observability Coverage（FR-002）：逐 使用者 × 來源 × 行為。
-- coverage = observable_sessions / total_sessions；total_sessions = 該使用者該來源期間內有 ≥1 則 user 訊息的 session。
CREATE TABLE coach_coverage (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id              bigint  NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id             bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  source              text    NOT NULL,
  behavior            text    NOT NULL,
  observable_sessions integer NOT NULL CHECK (observable_sessions >= 0),
  total_sessions      integer NOT NULL CHECK (total_sessions >= 0),
  coverage            numeric(5,4),                        -- total_sessions = 0 時為 NULL
  CONSTRAINT coach_coverage_key UNIQUE (run_id, user_id, source, behavior)
);

-- Skill 三態（FR-003）：被呼叫、被歸屬、被提及分開統計；『安裝』沒有資料來源，不在此表（API 回傳 null 並註明缺口）。
--   called_calls       tool_call.skill_name 的次數（Claude 為 Skill 工具；其他來源為『讀取 SKILL.md』推估）
--   attributed_msgs    message.skill（attribution）標記的訊息數（僅 Claude）
--   mentioned_msgs     user 訊息文字提到該 Skill 名稱或以 /名稱 觸發的訊息數
CREATE TABLE coach_skill_stat (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id          bigint  NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id         bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  source          text    NOT NULL,
  skill_name      text    NOT NULL,
  called_calls    integer NOT NULL DEFAULT 0,
  attributed_msgs integer NOT NULL DEFAULT 0,
  mentioned_msgs  integer NOT NULL DEFAULT 0,
  CONSTRAINT coach_skill_stat_key UNIQUE (run_id, user_id, source, skill_name)
);

-- 小型設定（排程等），鍵值 jsonb。
CREATE TABLE coach_setting (
  key        text PRIMARY KEY,
  value      jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text        NOT NULL DEFAULT 'system'
);
INSERT INTO coach_setting (key, value) VALUES ('schedule', '{"enabled": true, "hour": 3}'::jsonb);
