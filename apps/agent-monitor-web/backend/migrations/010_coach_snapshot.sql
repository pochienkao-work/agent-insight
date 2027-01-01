-- Agent Coaching 月度快照與成長趨勢（P5）。
-- 規格 agent-coach-20261102：FR-501（月度快照）、FR-502（成長趨勢）、FR-503（成長問題回答）。
-- 由 app.migrate 在 web schema 內執行；只新增 Web 自己的資料，不更動 public（AgentMonitor）。

-- 月度快照以專用批次產生：資料期間＝整個日曆月（以預設時區的月界線切）。
ALTER TABLE coach_run DROP CONSTRAINT coach_run_trigger_check;
ALTER TABLE coach_run ADD CONSTRAINT coach_run_trigger_check CHECK (trigger IN ('schedule', 'manual', 'snapshot'));

-- 快照：把某個月、某位使用者、某個規則版本的分數、指標、覆蓋與訊號『固化』下來。
--   · 一旦建立就不可修改（trigger），不被後續規則變更、批次重跑覆寫；同（使用者, 月份, 規則版本）只留第一筆。
--   · 趨勢比較只在『相同規則版本與公式版本』之間成立；版本不同的快照並列呈現但標示不可直接比較。
--   · 使用者被刪除時快照一併刪除（個人資料不應在人不在之後繼續保留）。
CREATE TABLE coach_snapshot (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  month            text    NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  rule_version     integer NOT NULL,
  rule_checksum    text,
  run_id           bigint,                                  -- 產生當下的批次（之後可能被取代，不設 FK）
  period_from      timestamptz NOT NULL,
  period_to        timestamptz NOT NULL,
  formula_versions jsonb   NOT NULL,
  tasks            integer NOT NULL CHECK (tasks >= 0),
  scores           jsonb   NOT NULL,                        -- 維度分數（含狀態、原因、覆蓋率、組成）
  metrics          jsonb   NOT NULL,                        -- 效率指標（含樣本數、基礎、原因）
  indicators       jsonb   NOT NULL,                        -- FR-502 五項：thinking／planning／execution／verification／collaboration
  signals          jsonb   NOT NULL,                        -- FR-503 用：返工率、Skill 運用比率、使用的 Agent 數、跨 Agent 流向…
  calibration      text    NOT NULL DEFAULT 'uncalibrated',
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       text    NOT NULL,
  CONSTRAINT coach_snapshot_key UNIQUE (user_id, month, rule_version)
);
CREATE INDEX coach_snapshot_user_idx ON coach_snapshot (user_id, month);

CREATE FUNCTION coach_snapshot_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '月度快照一經建立就不可修改（%）', OLD.month USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER coach_snapshot_immutable_trg BEFORE UPDATE ON coach_snapshot
  FOR EACH ROW EXECUTE FUNCTION coach_snapshot_immutable();
