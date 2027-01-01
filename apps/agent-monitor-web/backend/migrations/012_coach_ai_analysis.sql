-- 協作總覽 AI 分析（規格 coach-ai-analysis-20261111）：LLM 對每位使用者六張協作總覽卡片產出的改善意見。
-- 由 app.migrate 在 web schema 內執行；只新增 Web 自己的資料，不更動 public（AgentMonitor）。
-- 原則：只存 LLM 產出的意見，不存送給 LLM 的輸入內容（D9）；歷史版本永久保留，不設刪除或保留期限（D16）。

-- 分析執行紀錄：一次觸發（手動全員／手動指定／隨每日批次／獨立排程）對應一筆。
CREATE TABLE coach_ai_run (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trigger      text    NOT NULL CHECK (trigger IN ('manual_all', 'manual_selected', 'with_batch', 'independent')),
  triggered_by text    NOT NULL,
  scope        jsonb   NOT NULL DEFAULT '{}'::jsonb,        -- 全員：{"all":true}；指定：{"userIds":[…]} 或 {"teamId":…}
  tier         text    NOT NULL CHECK (tier IN ('local', 'cloud')),
  status       text    NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
  total        integer NOT NULL DEFAULT 0 CHECK (total >= 0),
  succeeded    integer NOT NULL DEFAULT 0 CHECK (succeeded >= 0),
  failed       integer NOT NULL DEFAULT 0 CHECK (failed >= 0),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  error        text
);
-- 同一時間只允許一個分析執行（比照分析批次）。
CREATE UNIQUE INDEX coach_ai_run_single_running ON coach_ai_run ((true)) WHERE status = 'running';
CREATE INDEX coach_ai_run_started_idx ON coach_ai_run (started_at DESC);

-- 分析結果：每次執行、每位使用者、每張卡片一筆（歷史版本）。使用者被刪除時一併刪除（個人資料不應在人不在之後繼續保留）。
CREATE TABLE coach_ai_analysis (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  card_key       text    NOT NULL CHECK (card_key IN ('collaboration_score', 'thinking', 'working', 'agent_collaboration', 'improvement_coach', 'behavior_evolution')),
  run_id         bigint  NOT NULL REFERENCES coach_ai_run (id),
  report_run_id  bigint,                                    -- 分析當時協作總覽所用的分析批次（之後可能被取代，不設 FK）
  rule_version   integer,
  content        jsonb,                                     -- 成功：{"points":["…", …]}；失敗為 NULL
  status         text    NOT NULL CHECK (status IN ('ok', 'failed')),
  error          text,
  llm_call_id    bigint,                                    -- 對應 coach_llm_call（稽核），不設 FK
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT coach_ai_analysis_content_check CHECK ((status = 'ok' AND content IS NOT NULL) OR (status = 'failed'))
);
CREATE INDEX coach_ai_analysis_latest_idx ON coach_ai_analysis (user_id, card_key, created_at DESC, id DESC);
CREATE INDEX coach_ai_analysis_run_idx ON coach_ai_analysis (run_id);
