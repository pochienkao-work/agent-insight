-- 工具呼叫的動作分類（plan codex-gemini-coverage-20261104 / step-006，決策 D1）。
-- 只保存分類（test／lint／build／commit），不保存指令全文，也不保存執行結果（無法判定是否通過）。
-- 純新增可為 NULL 的欄位：舊資料維持 NULL，既有查詢不受影響。
ALTER TABLE tool_call ADD COLUMN action_kind text CHECK (action_kind IN ('test', 'lint', 'build', 'commit'));
CREATE INDEX tool_call_action_kind_idx ON tool_call (action_kind) WHERE action_kind IS NOT NULL;
