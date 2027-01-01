-- 子 Agent 對話不計入「使用者行為」指標與分數（plan antigravity-source-20261203，決策 D3）。
-- 分析口徑改變，因此以目前啟用的規則集為底遞增版本（內容相同），讓舊月度快照與新快照不直接比較。
-- 全新安裝（啟用中的規則集還沒有行為規則）不需處理：預設規則集由後端啟動時建立，沒有舊快照可混淆。
DO $$
DECLARE
  base coach_rule_set%ROWTYPE;
  next_version integer;
BEGIN
  SELECT * INTO base FROM coach_rule_set WHERE is_active AND jsonb_exists(rules, 'behaviors') LIMIT 1;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT max(version) + 1 INTO next_version FROM coach_rule_set;
  UPDATE coach_rule_set SET is_active = false WHERE id = base.id;
  INSERT INTO coach_rule_set (version, name, params, rules, is_active, created_by, checksum)
  VALUES (next_version, 'v' || next_version || ' 排除子 Agent 對話', base.params, base.rules, true, 'system', base.checksum);
END
$$;
