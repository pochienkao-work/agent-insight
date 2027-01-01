-- agent-monitor 預設模型單價（33 筆；等同 migration 005 + 006）。
-- 需先執行 agent-monitor-db-schema.sql。可重複執行，已存在的 (model, effective_from) 不會被覆蓋。
--   docker exec -i agent-monitor-db psql -U cm_admin -d agent_monitor < agent-monitor-db-seed-model-price.sql

-- 預設模型單價（USD / 每百萬 token）。使用者可在「設定與匯入」修改；改價會新增版本，不覆蓋此處的紀錄。
-- 只收錄能在官方價目頁查證的模型；查不到的（例如 codex-auto-review）不預設，費用顯示「—」。
-- 來源與查證日期：
--   OpenAI  https://developers.openai.com/api/docs/pricing （2026-10-19 查證，Standard 層級、輸入 ≤272K token 的價格；長上下文加價未模型化）
--   Google  https://ai.google.dev/gemini-api/docs/pricing （頁面標示 2026-10-16 更新，付費層 Standard、輸入 ≤200K 的價格；長上下文加價未模型化）
-- OpenAI 與 Gemini 沒有「快取寫入」費用，cache_write 為 0；cache_read 為快取輸入單價。
-- Gemini 的 thinking token 與輸出同價，已併入 output。
-- 有日期條件的促銷價以兩個版本表示（EPOCH 起算一筆、調價日起算一筆）。
INSERT INTO model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from) VALUES
  ('gpt-5.5',               5.00, 30.00, 0, 0.50,  '1970-01-01T00:00:00Z'),
  ('gpt-5.4-mini',          0.75,  4.50, 0, 0.075, '1970-01-01T00:00:00Z'),
  ('gpt-5.6-terra',         2.00, 12.00, 0, 0.20,  '1970-01-01T00:00:00Z'),
  ('gpt-5.6-luna',          0.20,  1.20, 0, 0.02,  '1970-01-01T00:00:00Z'),
  ('gemini-3.1-pro-preview',2.00, 12.00, 0, 0.20,  '1970-01-01T00:00:00Z'),
  ('gemini-3-flash-preview',0.50,  3.00, 0, 0.05,  '1970-01-01T00:00:00Z'),
  ('gemini-3.5-flash-lite', 0.30,  2.50, 0, 0.03,  '1970-01-01T00:00:00Z'),
  ('gemini-3.1-flash-lite', 0.25,  1.50, 0, 0.025, '1970-01-01T00:00:00Z'),
  ('gemini-2.5-pro',        1.25, 10.00, 0, 0.125, '1970-01-01T00:00:00Z'),
  ('gemini-2.5-flash',      0.30,  2.50, 0, 0.03,  '1970-01-01T00:00:00Z'),
  ('gemini-2.5-flash-lite', 0.10,  0.40, 0, 0.01,  '1970-01-01T00:00:00Z'),
  -- 有促銷期間的模型：促銷價 → 調價日起的正式價
  ('gemini-3.8-flash',      0.75,  3.75, 0, 0.075, '1970-01-01T00:00:00Z'),
  ('gemini-3.8-flash',      1.50,  7.50, 0, 0.15,  '2027-01-01T00:00:00Z'),
  ('gemini-3.6-flash',      0.75,  3.75, 0, 0.075, '1970-01-01T00:00:00Z'),
  ('gemini-3.6-flash',      1.50,  7.50, 0, 0.15,  '2027-01-01T00:00:00Z'),
  ('gemini-4-argon',        2.00, 10.00, 0, 0.10,  '1970-01-01T00:00:00Z'),
  ('gemini-4-argon',        4.00, 20.00, 0, 0.20,  '2026-12-01T00:00:00Z')
ON CONFLICT (model, effective_from) DO NOTHING;

-- Claude 預設模型單價（USD / 每百萬 token）。
-- 資料來源：Anthropic Claude API 官方 Pricing，2026-10-20 查證。
-- https://platform.claude.com/docs/en/about-claude/pricing
-- cache_write 採官方預設 5 分鐘 prompt cache 寫入價；cache_read 為 cache hit／refresh 價。
-- 不含 Batch API、Fast mode、資料落地區域與雲端供應商加價。
-- Claude Haiku 5.5 在單次 prompt 超過 100K token 時另有較高費率；現有資料模型沒有
-- 單次 prompt 長度欄位，因此此處先採標準（<=100K）費率，超長 prompt 應由使用者另行調整。
-- 僅新增尚未設定的模型，不覆蓋使用者自行維護的單價或歷史版本。
INSERT INTO model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from) VALUES
  ('claude-fable-5-1',            10.00, 50.00, 12.500, 0.250, '1970-01-01T00:00:00Z'),
  ('claude-mythos-5-1',           10.00, 50.00, 12.500, 0.250, '1970-01-01T00:00:00Z'),
  ('claude-opus-5-5',              4.00, 20.00,  5.000, 0.200, '1970-01-01T00:00:00Z'),
  ('claude-sonnet-5-5',            2.00, 10.00,  2.500, 0.100, '1970-01-01T00:00:00Z'),
  ('claude-haiku-5-5',             0.10,  0.50,  0.125, 0.010, '1970-01-01T00:00:00Z'),
  ('claude-fable-5',              10.00, 50.00, 12.500, 1.000, '1970-01-01T00:00:00Z'),
  ('claude-mythos-5',             10.00, 50.00, 12.500, 1.000, '1970-01-01T00:00:00Z'),
  ('claude-opus-5',                5.00, 25.00,  6.250, 0.500, '1970-01-01T00:00:00Z'),
  ('claude-opus-4-8',              5.00, 25.00,  6.250, 0.500, '1970-01-01T00:00:00Z'),
  ('claude-opus-4-7',              5.00, 25.00,  6.250, 0.500, '1970-01-01T00:00:00Z'),
  ('claude-opus-4-6',              5.00, 25.00,  6.250, 0.500, '1970-01-01T00:00:00Z'),
  ('claude-opus-4-5-20251101',     5.00, 25.00,  6.250, 0.500, '1970-01-01T00:00:00Z'),
  ('claude-sonnet-5',              2.00, 10.00,  2.500, 0.200, '1970-01-01T00:00:00Z'),
  ('claude-sonnet-4-6',            3.00, 15.00,  3.750, 0.300, '1970-01-01T00:00:00Z'),
  ('claude-sonnet-4-5-20250929',   3.00, 15.00,  3.750, 0.300, '1970-01-01T00:00:00Z'),
  ('claude-haiku-4-5-20251001',    1.00,  5.00,  1.250, 0.100, '1970-01-01T00:00:00Z')
ON CONFLICT (model, effective_from) DO NOTHING;
