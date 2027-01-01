-- Agent Coaching 報告（P4）。
-- 規格 agent-coach-20261102：FR-402（Individual）、FR-403（Team）、FR-404（Organization）、FR-405（可重現與匯出）。
-- 由 app.migrate 在 web schema 內執行；只新增 Web 自己的資料，不更動 public（AgentMonitor）。

-- 報告是『產製當下的快照』：content 保存完整內容，之後批次被取代、規則升版也不會改變已產出的報告。
-- content_hash 是排除產製時間後的內容雜湊：同一批次、同一對象重製，雜湊必須相同（可重現）。
-- Team／Organization 報告只有彙總，不含個別使用者；人數不足時內容只剩人數與說明（suppressed）。
CREATE TABLE coach_report (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type            text    NOT NULL CHECK (type IN ('individual', 'team', 'organization')),
  subject_user_id bigint,                                  -- individual 才有；不設 FK：使用者刪除後報告仍保留（但本人已不存在，僅管理員可讀）
  subject_code    text,                                    -- 去識別化代號（報告內一律使用代號）
  team_id         bigint  REFERENCES coach_team (id),
  run_id          bigint,                                  -- 產製時依據的批次（批次被取代後仍保留紀錄，不設 FK）
  period_from     timestamptz,
  period_to       timestamptz,
  rule_version    integer,
  formula_versions jsonb  NOT NULL,
  generated_at    timestamptz NOT NULL DEFAULT now(),
  generated_by    text    NOT NULL,                        -- 帳號文字
  simulated       boolean NOT NULL DEFAULT false,
  content         jsonb   NOT NULL,
  content_hash    text    NOT NULL,
  CONSTRAINT coach_report_shape CHECK (
    (type = 'individual' AND subject_user_id IS NOT NULL AND team_id IS NULL) OR
    (type = 'team' AND team_id IS NOT NULL AND subject_user_id IS NULL) OR
    (type = 'organization' AND subject_user_id IS NULL AND team_id IS NULL))
);
CREATE INDEX coach_report_subject_idx ON coach_report (subject_user_id, generated_at DESC);
CREATE INDEX coach_report_type_idx ON coach_report (type, generated_at DESC);
