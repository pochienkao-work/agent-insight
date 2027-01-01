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
