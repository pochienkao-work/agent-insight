-- session 標題來源：custom-title（使用者自訂）優先於 ai-title（AI 產生）
ALTER TABLE session ADD COLUMN title_origin text CHECK (title_origin IN ('ai', 'custom'));
