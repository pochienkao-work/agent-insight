-- Agent Coaching 行為輪廓、成熟度、Agent 使用策略與人工抽樣審閱（P2）。
-- 規格 agent-coach-20261102：FR-203（行為輪廓）、FR-204（成熟度）、FR-205（Agent 使用策略）、step-007 PoC／偵測層級校準。
-- 由 app.migrate 在 web schema 內執行；只新增 Web 自己的資料，不更動 public（AgentMonitor）。

-- 任務新增：主要模型（該 session 回應次數最多的模型）與用到的不同模型數（Agent／模型選擇分析用；沒有 model 欄位的來源為 NULL／0）。
ALTER TABLE coach_task ADD COLUMN primary_model text;
ALTER TABLE coach_task ADD COLUMN models_used integer NOT NULL DEFAULT 0 CHECK (models_used >= 0);

-- 行為輪廓（每位使用者每個批次一列）。四個 jsonb 欄位的結構見 profile.py：
--   tendencies 七種傾向（高／中高／中／低／資料不足）與組成；work_mode 工作模式；maturity 成熟度 L1–L5（或不評等）；strategy Agent 使用策略。
-- 措辭一律是『觀察到…傾向』，不推論想法或能力；maturity 恆附免責，不得單獨作為考核依據。
CREATE TABLE coach_profile (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id          bigint  NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id         bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  tendencies      jsonb   NOT NULL,
  work_mode       jsonb   NOT NULL,
  maturity        jsonb   NOT NULL,
  strategy        jsonb   NOT NULL,
  formula_version text    NOT NULL,
  calibration     text    NOT NULL DEFAULT 'uncalibrated',
  CONSTRAINT coach_profile_key UNIQUE (run_id, user_id)
);

-- 人工抽樣審閱（PoC 與偵測層級校準的依據）。
-- 審閱結果必須在批次被取代後仍然有效，所以不引用 coach_evidence.id，而是保存可重新對應的『來源參照』。
-- 只能衡量精確度（被判為出現的是否真的出現）；召回率無法由抽樣證據得知（沒被抓到的看不到）。
CREATE TABLE coach_review (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reviewer         text    NOT NULL,                    -- 審閱者帳號文字
  reviewed_at      timestamptz NOT NULL DEFAULT now(),
  rule_set_version integer NOT NULL,
  user_id          bigint  NOT NULL,                    -- 不設 FK：使用者刪除後審閱統計仍保留
  source           text    NOT NULL,
  session_id       text    NOT NULL,
  behavior         text    NOT NULL,
  detector         text    NOT NULL CHECK (detector IN ('rule', 'rule+llm', 'llm')),
  rule_key         text,
  message_id       bigint,
  tool_use_id      text,
  confidence       numeric(4,3) NOT NULL,
  verdict          text    NOT NULL CHECK (verdict IN ('correct', 'incorrect', 'unclear')),
  note             text    NOT NULL DEFAULT '' CHECK (length(note) <= 500)
);
-- 同一個來源參照＋行為＋規則＋偵測方式只能有一筆最新審閱（重審會覆蓋）
CREATE UNIQUE INDEX coach_review_ref_key ON coach_review
  (session_id, behavior, coalesce(rule_key, ''), coalesce(message_id, -1), coalesce(tool_use_id, ''), detector, rule_set_version);
CREATE INDEX coach_review_behavior_idx ON coach_review (behavior, detector, rule_key);
