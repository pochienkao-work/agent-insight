-- Agent Coaching 基礎（P0）：團隊分組、成員歷史、存取與異動稽核。
-- 由 app.migrate 在 web schema 內執行，檔案內不寫 schema 前綴；只新增 Web 自己的資料表，不更動 public。
-- 規格：agent-coach-20261102 FR-004（存取控制與稽核）、FR-007（團隊分組與歷史）。

-- 團隊（FR-007）。不刪除，只停用，以保留歷史。名稱不分大小寫唯一。
CREATE TABLE coach_team (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text        NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 100),
  description text        NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  is_active   boolean     NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX coach_team_name_key ON coach_team (lower(name));

-- 團隊成員與生效區間（FR-007：團隊異動保留歷史；Team 報告依生效日彙總）。
-- valid_from 含、valid_to 不含（NULL＝目前仍有效）。同一人在同一團隊的區間不得重疊（由應用層檢查，並以唯一索引擋同時兩筆「目前有效」）。
-- user_id 刪除時一併刪除其成員紀錄（使用者被刪除即不再可歸屬；團隊報告不再包含）。
CREATE TABLE coach_team_member (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  team_id    bigint      NOT NULL REFERENCES coach_team (id),
  user_id    bigint      NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  valid_from date        NOT NULL DEFAULT current_date,
  valid_to   date,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT coach_team_member_range CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE INDEX coach_team_member_team_idx ON coach_team_member (team_id, valid_from);
CREATE INDEX coach_team_member_user_idx ON coach_team_member (user_id, valid_from);
CREATE UNIQUE INDEX coach_team_member_open_key ON coach_team_member (team_id, user_id) WHERE valid_to IS NULL;

-- 存取與異動稽核（FR-004、spec §9 稽核）。
-- actor／subject 同時存「id」與「當時的帳號文字」：使用者之後被刪除或改名，稽核仍可讀。
-- subject_code 為對外使用的去識別化代號（應用層以 HMAC 產生），報告與畫面使用代號而非帳號。
-- detail 只放簡短的結構化資訊（例如團隊名稱、區間），不放對話內容。
CREATE TABLE coach_access_log (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at              timestamptz NOT NULL DEFAULT now(),
  actor_user_id   bigint,
  actor_account   text        NOT NULL,
  action          text        NOT NULL CHECK (length(action) BETWEEN 1 AND 64),
  allowed         boolean     NOT NULL DEFAULT true,
  subject_user_id bigint,
  subject_code    text,
  detail          jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX coach_access_log_at_idx ON coach_access_log (at DESC);
CREATE INDEX coach_access_log_subject_idx ON coach_access_log (subject_user_id, at DESC);
CREATE INDEX coach_access_log_actor_idx ON coach_access_log (actor_user_id, at DESC);
