//! 合併對話紀錄：Session 清單與單一時間軸（提問、回覆、工具呼叫、變更檔案）。
use super::{resolve_range, rows};
use anyhow::Result;
use rusqlite::{named_params, Connection};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SessionFilter {
    pub q: Option<String>,
    pub source: Option<String>,
    pub category: Option<String>,
    pub range: Option<String>,
    pub project_id: Option<i64>,
    pub session_id: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

pub const UNCLASSIFIED: &str = "Unclassified";

const SELECT: &str = "
  SELECT s.session_id AS sessionId, s.source, s.title, s.is_subagent AS isSubagent, s.agent_name AS agentName,
         s.parent_session_id AS parentSessionId, s.first_ts AS firstTs, s.last_ts AS lastTs,
         p.id AS projectId, p.folder_key AS folderKey, p.display_path AS displayPath,
         coalesce(s.category, 'Unclassified') AS category, s.category_confidence AS categoryConfidence, s.category_method AS categoryMethod,
         (SELECT count(*) FROM message m WHERE m.session_id = s.session_id) AS messages,
         (SELECT coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0)
            FROM usage u JOIN message m ON m.id = u.message_id WHERE m.session_id = s.session_id) AS tokens,
         EXISTS (SELECT 1 FROM usage u JOIN message m ON m.id = u.message_id WHERE m.session_id = s.session_id) AS hasTokens,
         (SELECT count(DISTINCT t.file_path) FROM tool_call t JOIN message m ON m.id = t.message_id
            WHERE m.session_id = s.session_id AND t.file_path IS NOT NULL) AS changedFiles
  FROM session s JOIN project p ON p.id = s.project_id";

fn bools(mut m: Map<String, Value>) -> Value {
    for k in ["isSubagent", "hasTokens"] {
        let v = m.get(k).and_then(Value::as_i64).unwrap_or(0) != 0;
        m.insert(k.into(), v.into());
    }
    Value::Object(m)
}

fn like(q: &str) -> String {
    format!("%{}%", q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"))
}

pub fn list_sessions(conn: &Connection, f: &SessionFilter) -> Result<Vec<Value>> {
    let (from, to) = resolve_range(f.range.as_deref().unwrap_or("all"));
    let source = f.source.as_deref().filter(|s| !s.is_empty() && *s != "all");
    let category = f.category.as_deref().filter(|s| !s.is_empty());
    let q = f.q.as_deref().map(str::trim).filter(|s| !s.is_empty());
    // trigram 索引至少需要 3 個字元；較短的關鍵字改用 LIKE
    let (fts, pattern) = match q {
        Some(q) if q.chars().count() >= 3 => (Some(format!("\"{}\"", q.replace('"', "\"\""))), Some(like(q))),
        Some(q) => (None, Some(like(q))),
        None => (None, None),
    };
    let matched = if fts.is_some() {
        "SELECT m.session_id FROM message_part_fts f JOIN message_part mp ON mp.rowid = f.rowid JOIN message m ON m.id = mp.message_id WHERE message_part_fts MATCH :fts"
    } else {
        "SELECT m.session_id FROM message_part mp JOIN message m ON m.id = mp.message_id WHERE :fts IS NULL AND mp.content LIKE :pattern ESCAPE '\\'"
    };
    let sql = format!(
        "{SELECT} WHERE (:sid IS NOT NULL OR (s.last_ts >= :from AND s.last_ts < :to))
           AND (:source IS NULL OR s.source = :source)
           AND (:category IS NULL OR coalesce(s.category, 'Unclassified') = :category)
           AND (:project IS NULL OR p.id = :project)
           AND (:sid IS NULL OR s.session_id = :sid)
           AND (:pattern IS NULL OR s.title LIKE :pattern ESCAPE '\\' OR s.session_id IN ({matched}))
         ORDER BY s.last_ts DESC LIMIT :limit OFFSET :offset"
    );
    let list = rows(
        conn,
        &sql,
        named_params! {
            ":from": from, ":to": to, ":source": source, ":category": category, ":project": f.project_id, ":sid": f.session_id,
            ":pattern": pattern, ":fts": fts, ":limit": f.limit.unwrap_or(100).clamp(1, 1000), ":offset": f.offset.unwrap_or(0),
        },
    )?;
    Ok(list.into_iter().map(bools).collect())
}

/// 左欄「專案 → Session」用的專案清單
pub fn list_projects(conn: &Connection) -> Result<Vec<Value>> {
    Ok(rows(
        conn,
        "SELECT p.id AS projectId, p.source, p.folder_key AS folderKey, p.display_path AS displayPath, count(s.session_id) AS sessions, max(s.last_ts) AS lastTs
         FROM project p JOIN session s ON s.project_id = p.id GROUP BY p.id ORDER BY lastTs DESC",
        [],
    )?
    .into_iter()
    .map(Value::Object)
    .collect())
}

fn links(conn: &Connection, column: &str, id: &str) -> Result<Vec<Value>> {
    let sql = format!("SELECT session_id AS sessionId, title, agent_name AS agentName FROM session WHERE {column} = ?1 ORDER BY first_ts, session_id");
    Ok(rows(conn, &sql, [id])?.into_iter().map(Value::Object).collect())
}

pub fn conversation(conn: &Connection, session_id: &str) -> Result<Value> {
    let Some(session) = list_sessions(conn, &SessionFilter { session_id: Some(session_id.into()), limit: Some(1), ..Default::default() })?.pop() else {
        return Ok(Value::Null);
    };
    let policy = crate::store::Policy::load(conn)?;
    let cutoff = policy.cutoff.clone();
    let mut messages = rows(
        conn,
        "SELECT m.id AS messageId, m.role, m.ts, m.model, m.skill, m.command, m.sidechain, m.thinking_state AS thinkingState,
                coalesce((SELECT group_concat(content, char(10)) FROM (SELECT content FROM message_part WHERE message_id = m.id ORDER BY rowid)), '') AS text
         FROM message m WHERE m.session_id = ?1 ORDER BY m.ts, m.id",
        [session_id],
    )?;
    // 超過保存期限但尚未清除的內容也不顯示
    let tools = rows(
        conn,
        "SELECT t.message_id AS messageId, t.tool_use_id AS toolUseId, t.name, t.file_path AS filePath, t.skill_name AS skillName, t.action_kind AS actionKind,
                CASE WHEN m.ts >= ?2 THEN t.input_text END AS input,
                r.tool_use_id IS NOT NULL AS hasResult, CASE WHEN m.ts >= ?2 THEN r.content END AS result, CASE WHEN m.ts >= ?2 THEN r.truncated ELSE 0 END AS truncated, r.is_error AS isError
         FROM tool_call t JOIN message m ON m.id = t.message_id LEFT JOIN tool_result r ON r.tool_use_id = t.tool_use_id
         WHERE m.session_id = ?1 ORDER BY m.ts, m.id, length(t.tool_use_id), t.tool_use_id",
        [session_id, cutoff.as_str()],
    )?;
    let thoughts = rows(
        conn,
        "SELECT h.message_id AS messageId, CASE WHEN m.ts >= ?2 THEN h.content END AS content, CASE WHEN m.ts >= ?2 THEN h.truncated ELSE 0 END AS truncated
         FROM thinking h JOIN message m ON m.id = h.message_id WHERE m.session_id = ?1 ORDER BY h.rowid",
        [session_id, cutoff.as_str()],
    )?;
    let group = |list: Vec<Map<String, Value>>| {
        let mut by_message: HashMap<i64, Vec<Value>> = HashMap::new();
        for row in list {
            by_message.entry(row["messageId"].as_i64().unwrap_or_default()).or_default().push(Value::Object(row));
        }
        by_message
    };
    let (mut tools, mut thoughts) = (group(tools), group(thoughts));
    for m in &mut messages {
        let id = m["messageId"].as_i64().unwrap_or_default();
        let side = m["sidechain"] != 0;
        m.insert("sidechain".into(), side.into());
        m.insert("toolCalls".into(), tools.remove(&id).unwrap_or_default().into());
        m.insert("thinking".into(), thoughts.remove(&id).unwrap_or_default().into());
    }
    let files = rows(
        conn,
        "SELECT t.file_path AS filePath, group_concat(DISTINCT t.name) AS tools, count(*) AS changes, min(m.ts) AS firstTs, max(m.ts) AS lastTs
         FROM tool_call t JOIN message m ON m.id = t.message_id WHERE m.session_id = ?1 AND t.file_path IS NOT NULL
         GROUP BY t.file_path ORDER BY lastTs DESC, t.file_path",
        [session_id],
    )?;
    let parent = match session["parentSessionId"].as_str() {
        Some(p) => links(conn, "session_id", p)?.pop(),
        None => None,
    };
    Ok(json!({ "keepToolResults": policy.results_since.is_some(), "keepThinking": policy.thinking_since.is_some(), "session": session, "messages": messages, "files": files, "parent": parent, "children": links(conn, "parent_session_id", session_id)? }))
}
