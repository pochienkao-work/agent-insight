-- Agent Coaching 效率指標與維度分數（P2）。
-- 規格 agent-coach-20261102：FR-201（工作效率指標）、FR-202（維度分數）；分數口徑見 spec §6.3 與 scoring.py。
-- 由 app.migrate 在 web schema 內執行；只新增 Web 自己的資料，不更動 public（AgentMonitor）。

-- 任務新增：最後一則訊息的角色（完成度代理指標用）、作用時長（秒；相鄰訊息間隔 ≤30 分鐘者才累計，避免跨日閒置灌水）。
ALTER TABLE coach_task ADD COLUMN last_role text;
ALTER TABLE coach_task ADD COLUMN active_seconds integer CHECK (active_seconds IS NULL OR active_seconds >= 0);

-- 每個（任務, 行為）的評估基礎：這個行為在這個任務上是『怎麼被評估的』。
--   fact      A 層：欄位本身就是事實（可直接計分）
--   llm       B／C 層且 LLM 實際處理成功（可計分）
--   fallback  LLM 不可用或失敗，只有粗略規則（預設不計分，權重由規則集參數 fallback_weight 決定）
-- 沒有評估的（來源沒有此類資料、缺少所需欄位、偵測模式 off）不會有這一列。
CREATE TABLE coach_task_eval (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id     bigint  NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id    bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  source     text    NOT NULL,
  session_id text    NOT NULL,
  behavior   text    NOT NULL,
  basis      text    NOT NULL CHECK (basis IN ('fact', 'llm', 'fallback')),
  present    boolean NOT NULL,                       -- 是否有信心達門檻的證據
  max_confidence numeric(4,3),
  CONSTRAINT coach_task_eval_key UNIQUE (run_id, session_id, behavior)
);
CREATE INDEX coach_task_eval_user_idx ON coach_task_eval (run_id, user_id, behavior);

-- 效率指標（FR-201）。source = 'all' 為該使用者全部來源合併；value 為 NULL 表示資料不足（分母為 0 或需要 LLM 而未啟用）。
CREATE TABLE coach_metric (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id          bigint  NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id         bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  source          text    NOT NULL,
  metric          text    NOT NULL,
  value           numeric(14,4),
  numerator       numeric(14,4),
  denominator     numeric(14,4),
  sample_n        integer NOT NULL DEFAULT 0,        -- 納入計算的任務數
  formula_version text    NOT NULL,
  basis           text    NOT NULL,                  -- measured（直接量測）| inferred（代理推論）
  reason          text,                              -- value 為 NULL 時的原因
  CONSTRAINT coach_metric_key UNIQUE (run_id, user_id, source, metric)
);

-- 維度分數（FR-202）。score 為 NULL＝資料不足（不是 0 分），reason 說明原因；components 保留每個行為的比率、目標、子分數與樣本，可逐項追溯。
CREATE TABLE coach_score (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id          bigint  NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id         bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  dimension       text    NOT NULL CHECK (dimension IN ('thinking', 'working', 'collaboration', 'overall')),
  score           numeric(5,1) CHECK (score IS NULL OR (score >= 0 AND score <= 100)),
  status          text    NOT NULL CHECK (status IN ('ok', 'insufficient')),
  reason          text,
  tasks           integer NOT NULL DEFAULT 0,
  evidence_count  integer NOT NULL DEFAULT 0,
  coverage        numeric(5,4),                      -- 該維度的有效（計分）覆蓋率
  components      jsonb   NOT NULL DEFAULT '[]'::jsonb,
  formula_version text    NOT NULL,
  calibration     text    NOT NULL DEFAULT 'uncalibrated',
  CONSTRAINT coach_score_key UNIQUE (run_id, user_id, dimension),
  CONSTRAINT coach_score_null_means_insufficient CHECK ((score IS NULL) = (status = 'insufficient'))
);
