//! token／費用、專案、SKILL、每小時統計與今日總覽。
use super::{resolve_range, rows};
use anyhow::Result;
use rusqlite::{named_params, Connection};
use serde_json::{json, Map, Value};

const SOURCE_ORDER: [&str; 5] = ["claude-code", "codex", "gemini", "antigravity", "copilot"];

/// 範圍內的 AI 回應，搭配訊息當下生效的單價（唯讀快取）。沒有單價時不計費並另外計數；
/// 只能以單價對應推算者另記 est_cost，不併入 cost。缺 token 的回應 has_usage = 0。
const PRICED: &str = "
WITH m AS (
  SELECT m.id, m.model, m.ts, m.session_id, s.source, s.project_id,
         u.message_id IS NOT NULL AS has_usage,
         coalesce(u.input_tokens, 0) AS i, coalesce(u.output_tokens, 0) AS o,
         coalesce(u.cache_creation_tokens, 0) AS cc, coalesce(u.cache_read_tokens, 0) AS cr,
         CASE WHEN u.message_id IS NOT NULL THEN (SELECT p.rowid FROM model_price_cache p
            WHERE p.model = m.model AND p.effective_from <= m.ts ORDER BY p.effective_from DESC LIMIT 1) END AS price_id
  FROM message m
  JOIN session s ON s.session_id = m.session_id
  LEFT JOIN usage u ON u.message_id = m.id
  WHERE m.ts >= :from AND m.ts < :to AND m.role = 'assistant' AND coalesce(m.model, '') <> '<synthetic>'
    AND (:source IS NULL OR s.source = :source)
), a AS (
  SELECT m.*, CASE WHEN m.has_usage AND m.price_id IS NULL THEN (SELECT p.rowid FROM model_price_cache p
       WHERE p.effective_from <= m.ts AND p.model = (SELECT al.priced_as FROM model_alias_cache al
              WHERE al.model = m.model AND al.effective_from <= m.ts ORDER BY al.effective_from DESC LIMIT 1)
       ORDER BY p.effective_from DESC LIMIT 1) END AS est_id
  FROM m
), b AS (
  SELECT a.*,
    (a.i * p.input_per_mtok + a.o * p.output_per_mtok + a.cc * p.cache_write_per_mtok + a.cr * p.cache_read_per_mtok) / 1000000.0 AS cost,
    (a.i * e.input_per_mtok + a.o * e.output_per_mtok + a.cc * e.cache_write_per_mtok + a.cr * e.cache_read_per_mtok) / 1000000.0 AS est_cost
  FROM a LEFT JOIN model_price_cache p ON p.rowid = a.price_id LEFT JOIN model_price_cache e ON e.rowid = a.est_id
)";

const SUMS: &str = "
  coalesce(sum(i), 0) AS input, coalesce(sum(o), 0) AS output,
  coalesce(sum(cc), 0) AS cacheCreation, coalesce(sum(cr), 0) AS cacheRead,
  coalesce(sum(i + o + cc + cr), 0) AS total,
  count(*) AS messages,
  total(cost) AS costUsd,
  count(*) FILTER (WHERE has_usage AND price_id IS NULL AND est_id IS NULL) AS unpricedMessages,
  count(*) FILTER (WHERE has_usage AND est_id IS NOT NULL) AS estimatedMessages,
  total(est_cost) AS estimatedCostUsd,
  count(*) FILTER (WHERE has_usage AND price_id IS NOT NULL) AS priced,
  count(*) FILTER (WHERE has_usage) AS withUsage,
  count(*) FILTER (WHERE NOT has_usage) AS noUsage";

fn int(m: &Map<String, Value>, k: &str) -> i64 {
    m.get(k).and_then(Value::as_i64).unwrap_or(0)
}

/// 由彙總欄位推得 costAvailable／costIncomplete，並移除內部欄位
fn finish_cost(m: &mut Map<String, Value>) -> (i64, i64) {
    let (priced, with_usage, no_usage) = (int(m, "priced"), int(m, "withUsage"), int(m, "noUsage"));
    let incomplete = int(m, "unpricedMessages") > 0 || no_usage > 0 || int(m, "estimatedMessages") > 0;
    for k in ["priced", "withUsage", "noUsage"] {
        m.shift_remove(k);
    }
    m.insert("costAvailable".into(), (priced > 0).into());
    m.insert("costIncomplete".into(), incomplete.into());
    (with_usage, priced)
}

fn source_param(source: Option<&str>) -> Option<&str> {
    source.filter(|s| !s.is_empty() && *s != "all")
}

/// 英數約 4 字元／token、CJK 約 1.5 字元／token（chars_v1，僅供無 token 紀錄的來源參考）
fn estimate_tokens(chars: i64, bytes: i64) -> i64 {
    if chars <= 0 {
        return 0;
    }
    let cjk = ((bytes - chars) as f64 / 2.0).clamp(0.0, chars as f64);
    ((chars as f64 - cjk) / 4.0 + cjk / 1.5).ceil() as i64
}

fn source_stats(conn: &Connection, from: &str, to: &str, source: Option<&str>) -> Result<Vec<Map<String, Value>>> {
    let p = named_params! {":from": from, ":to": to, ":source": source};
    let mut list = rows(conn, &format!("{PRICED} SELECT source, {SUMS} FROM b GROUP BY source"), p)?;
    for m in &mut list {
        let (with_usage, _) = finish_cost(m);
        m.insert("hasTokens".into(), (with_usage > 0).into());
    }
    let activity = rows(
        conn,
        "SELECT s.source, count(*) FILTER (WHERE m.role = 'user' AND m.sidechain = 0) AS prompts, count(DISTINCT m.session_id) AS sessions
         FROM message m JOIN session s ON s.session_id = m.session_id
         WHERE m.ts >= :from AND m.ts < :to AND (:source IS NULL OR s.source = :source) GROUP BY s.source",
        p,
    )?;
    for a in activity {
        let name = a["source"].clone();
        if !list.iter().any(|m| m["source"] == name) {
            let blank = json!({"source": name, "messages": 0, "input": 0, "output": 0, "cacheCreation": 0, "cacheRead": 0, "total": 0,
                "costUsd": 0, "unpricedMessages": 0, "costAvailable": false, "costIncomplete": false, "hasTokens": false});
            list.push(blank.as_object().cloned().unwrap_or_default());
        }
        for m in list.iter_mut().filter(|m| m["source"] == name) {
            m.insert("prompts".into(), a["prompts"].clone());
            m.insert("sessions".into(), a["sessions"].clone());
        }
    }
    for m in &mut list {
        m.entry("prompts").or_insert(0.into());
        m.entry("sessions").or_insert(0.into());
        if m["hasTokens"] == true {
            continue;
        }
        // 估算值獨立呈現，不併入任何實測欄位
        let e = rows(
            conn,
            "SELECT coalesce(sum(length(p.content)) FILTER (WHERE m.role = 'user'), 0) AS uc,
                    coalesce(sum(length(CAST(p.content AS BLOB))) FILTER (WHERE m.role = 'user'), 0) AS ub,
                    coalesce(sum(length(p.content)) FILTER (WHERE m.role = 'assistant'), 0) AS ac,
                    coalesce(sum(length(CAST(p.content AS BLOB))) FILTER (WHERE m.role = 'assistant'), 0) AS ab,
                    count(DISTINCT m.id) FILTER (WHERE m.role = 'assistant') AS msgs
             FROM message m JOIN session s ON s.session_id = m.session_id JOIN message_part p ON p.message_id = m.id
             LEFT JOIN usage u ON u.message_id = m.id
             WHERE m.ts >= :from AND m.ts < :to AND s.source = :source AND u.message_id IS NULL AND coalesce(m.model, '') <> '<synthetic>'",
            named_params! {":from": from, ":to": to, ":source": m["source"].as_str()},
        )?;
        let e = &e[0];
        let (input, output) = (estimate_tokens(int(e, "uc"), int(e, "ub")), estimate_tokens(int(e, "ac"), int(e, "ab")));
        if input + output > 0 {
            m.insert("estimate".into(), json!({"method": "chars_v1", "inputTokens": input, "outputTokens": output, "total": input + output, "messages": e["msgs"]}));
        }
    }
    list.sort_by_key(|m| SOURCE_ORDER.iter().position(|s| m["source"] == *s).unwrap_or(SOURCE_ORDER.len()));
    Ok(list)
}

pub fn token_stats(conn: &Connection, range: &str, source: Option<&str>) -> Result<Value> {
    let (from, to) = resolve_range(range);
    let source = source_param(source);
    let p = named_params! {":from": from, ":to": to, ":source": source};
    let mut totals = rows(conn, &format!("{PRICED} SELECT {SUMS} FROM b"), p)?.remove(0);
    finish_cost(&mut totals);
    let mut by_model = rows(conn, &format!("{PRICED} SELECT coalesce(model, '(unknown)') AS model, {SUMS} FROM b GROUP BY model ORDER BY total DESC"), p)?;
    by_model.iter_mut().for_each(|m| {
        finish_cost(m);
    });
    let by_source = source_stats(conn, &from, &to, source)?;
    let no_token: Vec<Value> = by_source.iter().filter(|m| m["hasTokens"] != true).map(|m| m["source"].clone()).collect();
    if !no_token.is_empty() {
        totals.insert("costIncomplete".into(), true.into());
    }
    Ok(json!({"range": {"from": from, "to": to}, "totals": totals, "byModel": by_model, "bySource": by_source, "noTokenSources": no_token}))
}

pub fn project_stats(conn: &Connection, range: &str, limit: Option<u32>, source: Option<&str>) -> Result<Value> {
    let (from, to) = resolve_range(range);
    let source = source_param(source);
    let sql = format!(
        "{PRICED}, agg AS (SELECT project_id, {SUMS} FROM b GROUP BY project_id),
         act AS (SELECT s.project_id, count(DISTINCT s.session_id) AS sessions, max(m.ts) AS lastTs
                 FROM session s JOIN message m ON m.session_id = s.session_id WHERE m.ts >= :from AND m.ts < :to GROUP BY s.project_id)
         SELECT p.id AS projectId, p.source, p.folder_key AS folderKey, p.display_path AS displayPath, act.sessions, act.lastTs, agg.*
         FROM project p JOIN act ON act.project_id = p.id LEFT JOIN agg ON agg.project_id = p.id
         WHERE (:source IS NULL OR p.source = :source)
         ORDER BY coalesce(agg.total, 0) DESC, act.sessions DESC, p.folder_key LIMIT {}",
        limit.map_or(-1, |l| l.max(1) as i64)
    );
    let mut list = rows(conn, &sql, named_params! {":from": from, ":to": to, ":source": source})?;
    for m in &mut list {
        m.shift_remove("project_id");
        for k in ["input", "output", "cacheCreation", "cacheRead", "total", "messages", "costUsd", "unpricedMessages", "estimatedMessages", "estimatedCostUsd"] {
            if m.get(k).is_none_or(Value::is_null) {
                m.insert(k.into(), 0.into());
            }
        }
        finish_cost(m);
    }
    Ok(json!(list))
}

pub fn skill_stats(conn: &Connection, range: &str, source: Option<&str>) -> Result<Value> {
    let (from, to) = resolve_range(range);
    let source = source_param(source);
    let p = named_params! {":from": from, ":to": to, ":source": source};
    let mut skill_rows = rows(
        conn,
        "SELECT m.skill AS skill, count(*) AS messages,
                coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0) AS tokens
         FROM message m JOIN session s ON s.session_id = m.session_id AND s.source = 'claude-code' AND (:source IS NULL OR s.source = :source)
              LEFT JOIN usage u ON u.message_id = m.id
         WHERE m.role = 'assistant' AND m.ts >= :from AND m.ts < :to
         GROUP BY m.skill ORDER BY messages DESC, m.skill NULLS LAST",
        p,
    )?;
    let total: i64 = skill_rows.iter().map(|r| int(r, "messages")).sum();
    let share = |n: i64, t: i64| if t == 0 { 0.0 } else { n as f64 / t as f64 };
    for r in &mut skill_rows {
        let s = share(int(r, "messages"), total);
        r.insert("share".into(), s.into());
    }
    // 「被呼叫」＝斜線指令＋Skill 工具（或讀取 SKILL.md）；與「安裝」「被提及」分開
    let invocations = rows(
        conn,
        "SELECT skill, sum(slash) AS slashCommands, sum(tool) AS toolCalls FROM (
           SELECT m.command AS skill, 1 AS slash, 0 AS tool FROM message m JOIN session s ON s.session_id = m.session_id
             WHERE s.source = 'claude-code' AND (:source IS NULL OR s.source = :source) AND m.role = 'user' AND m.sidechain = 0
               AND m.command IS NOT NULL AND m.ts >= :from AND m.ts < :to
           UNION ALL
           SELECT t.skill_name, 0, 1 FROM tool_call t JOIN message m ON m.id = t.message_id JOIN session s ON s.session_id = m.session_id
             WHERE (:source IS NULL OR s.source = :source) AND t.skill_name IS NOT NULL AND m.ts >= :from AND m.ts < :to
         ) GROUP BY skill ORDER BY sum(slash) + sum(tool) DESC, skill",
        p,
    )?;
    let tools = rows(
        conn,
        "SELECT s.source, t.name, count(*) AS calls, count(DISTINCT m.id) AS messages
         FROM tool_call t JOIN message m ON m.id = t.message_id JOIN session s ON s.session_id = m.session_id
         WHERE (:source IS NULL OR s.source = :source) AND m.ts >= :from AND m.ts < :to
         GROUP BY s.source, t.name ORDER BY calls DESC, s.source, t.name LIMIT 100",
        p,
    )?;
    if matches!(source, Some("codex" | "gemini" | "antigravity")) && !invocations.is_empty() {
        let total: i64 = invocations.iter().map(|x| int(x, "toolCalls")).sum();
        let read_rows: Vec<Value> = invocations
            .iter()
            .map(|x| json!({"skill": x["skill"], "messages": x["toolCalls"], "tokens": 0, "share": share(int(x, "toolCalls"), total)}))
            .collect();
        return Ok(json!({"totalMessages": total, "rows": read_rows, "invocations": invocations, "concept": "skill", "basis": "reads", "tools": tools}));
    }
    let concept = match source {
        Some("codex" | "antigravity") => "tool",
        Some("gemini" | "copilot") => "activity",
        _ => "skill",
    };
    Ok(json!({"totalMessages": total, "rows": skill_rows, "invocations": invocations, "concept": concept, "basis": "attribution", "tools": tools}))
}

pub fn hourly_stats(conn: &Connection, range: &str, source: Option<&str>) -> Result<Value> {
    let (from, to) = resolve_range(range);
    let source = source_param(source);
    let p = named_params! {":from": from, ":to": to, ":source": source};
    const FROM: &str = "FROM message m JOIN session s ON s.session_id = m.session_id AND (:source IS NULL OR s.source = :source)
        LEFT JOIN usage u ON u.message_id = m.id WHERE m.ts >= :from AND m.ts < :to";
    const TOKENS: &str = "coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0) AS tokens";
    let series = rows(
        conn,
        &format!(
            "SELECT strftime('%Y-%m-%dT%H:00', m.ts, 'localtime') AS hour, count(*) FILTER (WHERE m.role = 'assistant') AS messages,
                    count(*) FILTER (WHERE m.role = 'user' AND m.sidechain = 0) AS prompts, {TOKENS} {FROM} GROUP BY 1 ORDER BY 1"
        ),
        p,
    )?;
    let heatmap = rows(
        conn,
        &format!(
            "SELECT CAST(strftime('%w', m.ts, 'localtime') AS INTEGER) AS dow, CAST(strftime('%H', m.ts, 'localtime') AS INTEGER) AS hour,
                    count(*) FILTER (WHERE m.role = 'assistant') AS messages, {TOKENS} {FROM} GROUP BY 1, 2 ORDER BY 1, 2"
        ),
        p,
    )?;
    Ok(json!({"timezone": "local time", "series": series, "heatmap": heatmap}))
}

pub fn overview(conn: &Connection, source: Option<&str>) -> Result<Value> {
    let mut tokens = token_stats(conn, "today", source)?;
    let hourly = hourly_stats(conn, "today", source)?;
    let recent = super::sessions::list_sessions(conn, &super::sessions::SessionFilter { source: source.map(Into::into), limit: Some(5), ..Default::default() })?;
    Ok(json!({
        "generatedAt": crate::db::now_iso(),
        "timezone": "local time",
        "tokens": tokens["totals"].take(),
        "bySource": tokens["bySource"].take(),
        "noTokenSources": tokens["noTokenSources"].take(),
        "topProjects": project_stats(conn, "today", Some(5), source)?,
        "skills": skill_stats(conn, "today", source)?,
        "hourly": hourly["series"],
        "recentSessions": recent
    }))
}
