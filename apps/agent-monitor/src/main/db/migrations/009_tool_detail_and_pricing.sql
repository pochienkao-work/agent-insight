-- 工具呼叫的指令／參數、保存期限、模型單價對應（plan antigravity-source-20261203 / step-002）。

-- 指令與工具參數：寫入前已移除檔案內容與瀏覽器輸入、遮罩並限長；不存任何執行結果。
-- 舊資料維持 NULL（不回補）。到期由 purge_tool_call_detail() 清成 NULL，分類與統計欄位保留。
ALTER TABLE tool_call ADD COLUMN input_text text CHECK (input_text IS NULL OR length(input_text) <= 2000);
CREATE INDEX tool_call_input_idx ON tool_call (message_id) WHERE input_text IS NOT NULL;

-- 保存期限（全體適用，只有一列）。由 AgentMonitorWeb 管理者調整。
CREATE TABLE retention_setting (
  id           integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  detail_days  integer NOT NULL DEFAULT 180 CHECK (detail_days BETWEEN 1 AND 3650),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text
);
INSERT INTO retention_setting (id) VALUES (1);

-- 到期清除：只能清除參數欄位。SECURITY DEFINER 讓唯讀角色（Web）也能執行，而不需要 tool_call 的寫入權限。
CREATE FUNCTION purge_tool_call_detail()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  cleared integer;
BEGIN
  UPDATE tool_call t SET input_text = NULL
    FROM message m
   WHERE m.id = t.message_id AND t.input_text IS NOT NULL
     AND m.ts < now() - make_interval(days => (SELECT detail_days FROM retention_setting WHERE id = 1));
  GET DIAGNOSTICS cleared = ROW_COUNT;
  RETURN cleared;
END
$$;
REVOKE ALL ON FUNCTION purge_tool_call_detail() FROM PUBLIC;

-- 模型單價對應：沒有公開單價的模型（model）以另一個模型（priced_as）的單價估算。
-- 每次變更新增一筆保留歷史；計價取 effective_from <= 訊息時間 的最新一筆；priced_as 為 NULL 代表自該時間起取消對應。
-- 只在 model 本身沒有單價時使用，結果一律標示「估算」，不併入實測合計。
CREATE TABLE model_alias (
  id              bigserial PRIMARY KEY,
  model           text NOT NULL CHECK (model <> ''),
  priced_as       text CHECK (priced_as IS NULL OR (priced_as <> '' AND priced_as <> model)),
  effective_from  timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      text,
  UNIQUE (model, effective_from)
);
