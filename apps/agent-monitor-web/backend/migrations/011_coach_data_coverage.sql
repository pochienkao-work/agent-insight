-- 資料類別 Coverage（plan codex-gemini-coverage-20261104 / step-002）。
-- 與 coach_coverage（使用者×來源×『行為』）並存：本表是 使用者×來源×『資料類別』（用量、回應文字、Tool Call、檔案路徑、Skill、測試事件）。
-- 只新增 Web 自己的資料表，不更動 public（AgentMonitor）。隨分析批次計算（run_id），不另存歷史快照（決策 D3）。
--   kind = 'completeness'：每個 session 理應都有（用量、回應文字），coverage 低代表資料缺漏。
--   kind = 'capability'  ：視使用情境才會出現（Tool Call、檔案路徑、Skill、測試事件），coverage 不代表缺漏，
--                          只用來說明『該來源是否支援、本期有沒有觀察到』，不得據此扣分。
CREATE TABLE coach_data_coverage (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id              bigint  NOT NULL REFERENCES coach_run (id) ON DELETE CASCADE,
  user_id             bigint  NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
  source              text    NOT NULL,
  category            text    NOT NULL,
  observable_sessions integer NOT NULL CHECK (observable_sessions >= 0),
  total_sessions      integer NOT NULL CHECK (total_sessions >= 0),
  coverage            numeric(5,4),                        -- total_sessions = 0 時為 NULL
  CONSTRAINT coach_data_coverage_key UNIQUE (run_id, user_id, source, category)
);
