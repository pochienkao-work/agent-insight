//! 任務類別：本機規則判定（不使用 LLM），結果僅存本機、不進 outbox。
//! 類別與關鍵字沿用 AgentMonitorWeb coach/evidence.py；差異：判不出來或同分一律「未分類」，
//! 並為 Web 端沒有規則的 Problem Solving 補上少量明確關鍵字。
use anyhow::{bail, Result};
use fancy_regex::Regex;
use rusqlite::{params, Connection};
use std::collections::HashSet;
use std::sync::LazyLock;

/// 順序與文件對照表一致
const RULES: &[(&str, &str)] = &[
    ("Research", r"(研究|調查|搜尋|research|比較|survey|有哪些|介紹)"),
    ("Coding", r"(實作|新增功能|寫一個|implement|重構|refactor|function|元件|api)"),
    ("Debugging", r"(除錯|debug|bug|錯誤|error|exception|失敗|修復|crash|堆疊)"),
    ("Architecture Design", r"(架構|設計|architecture|design|模組劃分|資料模型|schema|介面設計)"),
    ("Documentation", r"(文件|文檔|readme|document|說明書|簡報|報告|spec|規格書)"),
    ("Data Analysis", r"(資料分析|統計|分析資料|sql|query|報表|圖表|dataframe|csv)"),
    ("Testing", r"(測試|\btest|pytest|vitest|jest|覆蓋率|coverage|驗收)"),
    ("Project Planning", r"(計畫|規劃|時程|roadmap|里程碑|專案管理|排程)"),
    ("Problem Solving", r"(怎麼解決|如何解決|解決方案|怎麼辦|troubleshoot)"),
];
static COMPILED: LazyLock<Vec<(&str, Regex)>> =
    LazyLock::new(|| RULES.iter().map(|(c, p)| (*c, Regex::new(&format!("(?i){p}")).expect("built-in rule"))).collect());

const EDIT_TOOLS: &str = "'edit','write','multiedit','notebookedit','apply_patch','write_to_file','replace_file_content','multi_replace_file_content','write_file','edit_file'";
const TURNS: usize = 6;
const TURN_CHARS: usize = 2000;

/// 規則結果的信心上限；一律視為低信心，不得用於能力判斷
pub const RULE_MAX_CONFIDENCE: f64 = 0.4;

/// 回傳 None 代表無法判定
pub fn classify(prompts: &[String], edits: i64) -> Option<(&'static str, f64)> {
    let text = prompts.join("\n");
    let mut scores: Vec<(&'static str, f64)> = COMPILED.iter().map(|(c, re)| (*c, re.find_iter(&text).filter_map(Result::ok).count() as f64)).collect();
    if edits >= 3 {
        if let Some(coding) = scores.iter_mut().find(|s| s.0 == "Coding") {
            coding.1 += 2.0;
        }
    }
    let total: f64 = scores.iter().map(|s| s.1).sum();
    let best = scores.iter().copied().max_by(|a, b| a.1.total_cmp(&b.1))?;
    if best.1 == 0.0 || scores.iter().filter(|s| s.1 == best.1).count() > 1 {
        return None;
    }
    let confidence = (0.2 + 0.2 * best.1 / total).min(RULE_MAX_CONFIDENCE);
    Some((best.0, (confidence * 1000.0).round() / 1000.0))
}

fn classify_session(conn: &Connection, session_id: &str, subagent: bool) -> Result<()> {
    // 子 Agent 的提問都是 sidechain（派工內容），主對話則只看使用者自己的提問
    let prompts: Vec<String> = conn
        .prepare_cached(
            "SELECT substr(coalesce((SELECT group_concat(content, char(10)) FROM message_part WHERE message_id = m.id), ''), 1, ?3)
             FROM message m WHERE m.session_id = ?1 AND m.role = 'user' AND (m.sidechain = 0 OR ?2) ORDER BY m.ts, m.id LIMIT ?4",
        )?
        .query_map(params![session_id, subagent, TURN_CHARS as i64, TURNS as i64], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let edits: i64 = conn.query_row(
        &format!("SELECT count(*) FROM tool_call t JOIN message m ON m.id = t.message_id WHERE m.session_id = ?1 AND lower(t.name) IN ({EDIT_TOOLS})"),
        [session_id],
        |r| r.get(0),
    )?;
    let (category, confidence) = classify(&prompts, edits).unzip();
    // category_locked 的條件是最後防線：手動結果永遠不被規則覆蓋
    conn.execute(
        "UPDATE session SET category = ?2, category_confidence = ?3, category_method = 'rule' WHERE session_id = ?1 AND category_locked = 0",
        params![session_id, category, confidence],
    )?;
    Ok(())
}

/// 重新計算未鎖定的 session。`only` 為 None 時全部重算；否則只算本次有異動與尚未判定過的。
pub fn reclassify(conn: &mut Connection, only: Option<&HashSet<String>>) -> Result<()> {
    let tx = conn.transaction()?;
    let sessions: Vec<(String, bool, bool)> = tx
        .prepare("SELECT session_id, is_subagent, category_method IS NULL FROM session WHERE category_locked = 0")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, subagent, never) in sessions {
        if never || only.is_none_or(|set| set.contains(&id)) {
            classify_session(&tx, &id, subagent)?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Some＝手動指定並鎖定（含「未分類」）；None＝解除鎖定，改回自動判定
pub fn set_manual(conn: &Connection, session_id: &str, category: Option<&str>) -> Result<()> {
    if let Some(c) = category {
        let value = if c == crate::queries::sessions::UNCLASSIFIED {
            None
        } else if RULES.iter().any(|r| r.0 == c) {
            Some(c)
        } else {
            bail!("Unknown task category");
        };
        let changed = conn.execute(
            "UPDATE session SET category = ?2, category_confidence = NULL, category_method = 'manual', category_locked = 1 WHERE session_id = ?1",
            params![session_id, value],
        )?;
        if changed == 0 {
            bail!("Session not found");
        }
    } else {
        conn.execute("UPDATE session SET category_locked = 0 WHERE session_id = ?1", [session_id])?;
        let subagent: bool = conn.query_row("SELECT is_subagent FROM session WHERE session_id = ?1", [session_id], |r| r.get(0))?;
        classify_session(conn, session_id, subagent)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(text: &str, edits: i64) -> Option<&'static str> {
        classify(&[text.to_string()], edits).map(|r| r.0)
    }

    #[test]
    fn covers_nine_categories_and_leaves_unclear_unclassified() {
        for (text, want) in [
            ("請研究有哪些做法", "Research"),
            ("實作一個新元件", "Coding"),
            ("幫我除錯這個 exception", "Debugging"),
            ("討論系統架構與 schema", "Architecture Design"),
            ("更新 README 說明書", "Documentation"),
            ("用 SQL 做資料分析", "Data Analysis"),
            ("補 pytest 覆蓋率", "Testing"),
            ("排一下時程與里程碑", "Project Planning"),
            ("這個狀況怎麼辦，如何解決", "Problem Solving"),
        ] {
            assert_eq!(one(text, 0), Some(want), "{text}");
        }
        assert_eq!(one("你好", 0), None);
        assert_eq!(one("你好", 2), None);
        assert_eq!(one("你好", 3), Some("Coding"));
        assert_eq!(one("測試這個錯誤", 0), None, "同分不猜");
        assert!(classify(&["除錯".into()], 0).unwrap().1 <= RULE_MAX_CONFIDENCE);
    }
}
