-- Agent Coaching 改善建議、個人改善計畫與建議回饋（P3）。
-- 規格 agent-coach-20261102：FR-301（改善建議）、FR-302（分階段個人改善計畫）、FR-303（成本效率建議）、FR-304（建議回饋）。
-- 由 app.migrate 在 web schema 內執行；只新增 Web 自己的資料，不更動 public（AgentMonitor）。

-- 改善建議（隨批次產生，隨批次被取代）。
-- 區分三層：observation（觀察事實，由程式以數字產生，**不由 LLM 生成**）、judgement（分析判斷）、action（建議行動）；
-- judgement／action 預設為範本文字，LLM 可用時改寫成更貼近個人情境（輸出經驗證）。
-- evidence 是證據參照（行為篩選條件、未出現該行為的任務 id…）；沒有可靠評估資料的領域不會產生建議（無證據不產出）。
CREATE TABLE coach_recommendation (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id          bigint  NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id         bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  area            text    NOT NULL CHECK (area IN ('task_planning', 'decomposition', 'verification', 'agent_selection', 'skill_utilization', 'cost_efficiency')),
  phase           integer NOT NULL CHECK (phase BETWEEN 1 AND 3),   -- 1 任務規劃、2 執行品質、3 Agent 協作
  priority        text    NOT NULL CHECK (priority IN ('high', 'medium', 'low')),
  observation     text    NOT NULL CHECK (length(observation) BETWEEN 1 AND 600),
  judgement       text    NOT NULL CHECK (length(judgement) BETWEEN 1 AND 600),
  action          text    NOT NULL CHECK (length(action) BETWEEN 1 AND 900),
  evidence        jsonb   NOT NULL,
  confidence      numeric(4,3) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  basis           text    NOT NULL CHECK (basis IN ('fact', 'llm')),        -- 觀察依據的是欄位事實，或 LLM 判讀的行為比率
  generated_by    text    NOT NULL CHECK (generated_by IN ('template', 'llm')),
  llm_call_id     bigint  REFERENCES coach_llm_call (id) ON DELETE SET NULL,
  estimate        jsonb,                                              -- 成本類的估算與前提；其他領域為 NULL
  formula_version text    NOT NULL,
  -- 無證據不產出：evidence 必須是非空陣列
  CONSTRAINT coach_recommendation_has_evidence CHECK (jsonb_typeof(evidence) = 'array' AND jsonb_array_length(evidence) > 0),
  CONSTRAINT coach_recommendation_key UNIQUE (run_id, user_id, area)
);

-- 個人改善計畫（使用者自己的狀態，**不隨批次被取代**；批次只負責新增或停用項目，不會覆蓋使用者標記的完成狀態）。
CREATE TABLE coach_plan (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL UNIQUE REFERENCES app_user (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE coach_plan_item (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  plan_id     bigint  NOT NULL REFERENCES coach_plan (id) ON DELETE CASCADE,
  area        text    NOT NULL,
  phase       integer NOT NULL CHECK (phase BETWEEN 1 AND 3),
  title       text    NOT NULL,
  action      text    NOT NULL,
  priority    text    NOT NULL CHECK (priority IN ('high', 'medium', 'low')),
  status      text    NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'done')),
  active      boolean NOT NULL DEFAULT true,           -- 最新批次仍建議這項為 true；不再觸發時為 false（已完成的項目仍保留）
  last_run_id bigint,
  completed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT coach_plan_item_key UNIQUE (plan_id, area),
  CONSTRAINT coach_plan_item_done_time CHECK ((status = 'done') = (completed_at IS NOT NULL))
);

-- 建議回饋（FR-304）：使用者對某個領域建議的評價；每人每領域一筆（可改）。不影響個人分數，管理員只看彙總。
CREATE TABLE coach_feedback (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  area       text   NOT NULL,
  rating     text   NOT NULL CHECK (rating IN ('adopted', 'useless', 'inaccurate')),
  note       text   NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  run_id     bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT coach_feedback_key UNIQUE (user_id, area)
);

-- 輪廓新增：本批次『未評估』的建議領域與原因（資料不足不下結論，要讓使用者看得到為什麼沒有建議）。
ALTER TABLE coach_profile ADD COLUMN not_evaluated jsonb NOT NULL DEFAULT '[]'::jsonb;
