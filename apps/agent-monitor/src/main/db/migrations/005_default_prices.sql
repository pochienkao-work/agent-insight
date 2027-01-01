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
