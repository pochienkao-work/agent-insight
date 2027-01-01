-- Agent Coaching 行為證據庫與 LLM 稽核／快取（P1）。
-- 規格 agent-coach-20261102：FR-101（證據庫）、FR-102／103（規則與 LLM 判讀）、FR-104（信心值）、FR-106（任務分類）。
-- 由 app.migrate 在 web schema 內執行；只新增 Web 自己的資料，不更動 public（AgentMonitor）。

-- 規則集：新增 checksum，並強制『已被批次使用的規則集內容不可修改』（step-003 殘留風險 3）。
ALTER TABLE coach_rule_set ADD COLUMN checksum text;

CREATE FUNCTION coach_rule_set_immutable() RETURNS trigger AS $$
BEGIN
  IF (NEW.params IS DISTINCT FROM OLD.params OR NEW.rules IS DISTINCT FROM OLD.rules OR NEW.version IS DISTINCT FROM OLD.version)
     AND EXISTS (SELECT 1 FROM coach_run WHERE rule_set_id = OLD.id) THEN
    RAISE EXCEPTION '規則集 v% 已被分析批次使用，內容不可修改；請新增版本', OLD.version USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER coach_rule_set_immutable_trg BEFORE UPDATE ON coach_rule_set
  FOR EACH ROW EXECUTE FUNCTION coach_rule_set_immutable();

-- LLM 呼叫稽核與快取（FR-103、D22）。
-- 快取鍵＝(purpose, prompt_version, model, input_hash)：同輸入、同提示版本、同模型直接取用先前結果，確保重跑可重現且不重複花費。
-- **不儲存輸入內容**（只存雜湊），輸出只存結構化結果（不含對話全文）。
CREATE TABLE coach_llm_call (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id         bigint      REFERENCES coach_run (id) ON DELETE SET NULL,
  purpose        text        NOT NULL,           -- task_category | behavior_confirm | behavior_judge | recommendation | skill_draft
  tier           text        NOT NULL,           -- local | cloud
  provider       text        NOT NULL,           -- openai-compat | stub
  model          text        NOT NULL,
  prompt_version text        NOT NULL,
  input_hash     text        NOT NULL,
  status         text        NOT NULL CHECK (status IN ('ok', 'error', 'invalid')),
  output         jsonb,
  error          text,
  tokens_in      integer,
  tokens_out     integer,
  latency_ms     integer,
  created_at     timestamptz NOT NULL DEFAULT now()
);
-- 只有成功的結果才進快取（失敗可重試）
CREATE UNIQUE INDEX coach_llm_call_cache_key ON coach_llm_call (purpose, prompt_version, model, input_hash) WHERE status = 'ok';
CREATE INDEX coach_llm_call_created_idx ON coach_llm_call (created_at DESC);
CREATE INDEX coach_llm_call_run_idx ON coach_llm_call (run_id);

-- 行為證據（FR-101）。欄位依 AGENTS.md：user_id、agent(source)、session_id、turn_id、evidence_type、behavior、observation、confidence。
-- 只存來源參照與簡短觀察，不複製對話全文。message_id／tool_use_id 指向 AgentMonitor 的 message／tool_call（不設 FK，避免 Web 與 AgentMonitor 表耦合）。
CREATE TABLE coach_evidence (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id        bigint      NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id       bigint      NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  source        text        NOT NULL,
  session_id    text        NOT NULL,
  turn_id       text,                            -- message.external_id
  message_id    bigint,                          -- public.message.id
  tool_use_id   text,                            -- public.tool_call.tool_use_id
  evidence_type text        NOT NULL CHECK (evidence_type IN ('user_text', 'assistant_text', 'tool_call', 'skill', 'message_meta', 'session_pattern')),
  behavior      text        NOT NULL,
  observation   text        NOT NULL CHECK (length(observation) BETWEEN 1 AND 300),
  confidence    numeric(4,3) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  detector      text        NOT NULL CHECK (detector IN ('rule', 'rule+llm', 'llm')),
  rule_key      text,                            -- 觸發的規則代號（LLM 判讀為 NULL）
  llm_call_id   bigint      REFERENCES coach_llm_call (id) ON DELETE SET NULL,
  ts            timestamptz,
  -- 必須有來源參照（無參照的結論不得入庫，spec FR-101）
  CONSTRAINT coach_evidence_has_reference CHECK (message_id IS NOT NULL OR tool_use_id IS NOT NULL OR evidence_type = 'session_pattern')
);
CREATE INDEX coach_evidence_user_idx ON coach_evidence (run_id, user_id, behavior);
CREATE INDEX coach_evidence_session_idx ON coach_evidence (run_id, session_id);
-- 同一批次內，同一來源參照＋同一規則＋同一行為只留一筆
CREATE UNIQUE INDEX coach_evidence_dedupe ON coach_evidence
  (run_id, session_id, behavior, coalesce(rule_key, ''), coalesce(message_id, -1), coalesce(tool_use_id, ''), detector);

-- Coverage：新增『實際被偵測器評估』的比例與有效偵測模式（step-001：B／C 層在 LLM 不可用時退回規則並計入缺口）。
--   coverage            ＝具備所需欄位的 session 比例（資料可得性，step-003）
--   evaluated_sessions  ＝其中實際被某個偵測器評估過的 session 數（LLM 不可用且無後備規則者為 0）
--   effective_mode      ＝實際採用的偵測方式：rule | rule_then_llm | llm | rule_fallback | none
ALTER TABLE coach_coverage ADD COLUMN evaluated_sessions integer NOT NULL DEFAULT 0 CHECK (evaluated_sessions >= 0);
ALTER TABLE coach_coverage ADD COLUMN effective_mode text NOT NULL DEFAULT 'none';
