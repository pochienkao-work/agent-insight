-- Agent Coaching Skill Intelligence（P3S）。
-- 規格 agent-coach-20261102：FR-601（Skill 推薦）、FR-602（Roadmap）、FR-603（草稿產生）、FR-604（審核與交付）、D21。
-- 由 app.migrate 在 web schema 內執行；只新增 Web 自己的資料，不更動 public（AgentMonitor）。
-- **第一版只產生草稿**：草稿只存在資料庫，核准後僅提供下載／複製，系統不會寫入任何 Agent 的 skills 目錄。

-- Skill 推薦（隨批次產生、隨批次被取代）。evidence 必須非空：沒有證據不推薦。
CREATE TABLE coach_skill_recommendation (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id     bigint  NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id    bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  skill_key  text    NOT NULL,
  rank       integer NOT NULL CHECK (rank >= 1),
  priority   text    NOT NULL CHECK (priority IN ('high', 'medium', 'low')),
  reason     text    NOT NULL CHECK (length(reason) BETWEEN 1 AND 600),
  area       text,                                   -- 對應的改善建議領域（連到個人改善計畫）
  evidence   jsonb   NOT NULL,
  confidence numeric(4,3) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  basis      text    NOT NULL CHECK (basis IN ('fact', 'llm')),
  formula_version text NOT NULL,
  CONSTRAINT coach_skill_recommendation_has_evidence CHECK (jsonb_typeof(evidence) = 'array' AND jsonb_array_length(evidence) > 0),
  CONSTRAINT coach_skill_recommendation_key UNIQUE (run_id, user_id, skill_key)
);

-- Skill 草稿與審核（使用者自己的狀態，不隨批次被取代）。
--   draft     剛產生，待審核
--   modified  使用者修改過（需重新掃描），待核准
--   approved  使用者核准（必須通過掃描）：之後只能下載／複製
--   rejected  使用者拒絕
-- 每次內容變更都重新掃描並更新 scan；content_hash 用於稽核與避免核准後被偷偷改動（核准後內容不可再改）。
CREATE TABLE coach_skill_draft (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  skill_key       text    NOT NULL,
  version         integer NOT NULL CHECK (version >= 1),
  status          text    NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'modified', 'approved', 'rejected')),
  name            text    NOT NULL,
  content         text    NOT NULL CHECK (length(content) BETWEEN 1 AND 20000),
  original_content text   NOT NULL,
  content_hash    text    NOT NULL,
  generated_by    text    NOT NULL CHECK (generated_by IN ('template', 'llm')),
  llm_call_id     bigint  REFERENCES coach_llm_call (id) ON DELETE SET NULL,
  prompt_version  text,
  scan            jsonb   NOT NULL,
  source_run_id   bigint,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  reviewed_at     timestamptz,
  CONSTRAINT coach_skill_draft_key UNIQUE (user_id, skill_key, version),
  -- 沒有通過掃描就不可能是 approved（資料庫層的最後一道防線）
  CONSTRAINT coach_skill_draft_approved_passed CHECK (status <> 'approved' OR (scan ->> 'passed') = 'true'),
  CONSTRAINT coach_skill_draft_reviewed_time CHECK ((status IN ('approved', 'rejected')) = (reviewed_at IS NOT NULL))
);
CREATE INDEX coach_skill_draft_user_idx ON coach_skill_draft (user_id, skill_key, version DESC);
