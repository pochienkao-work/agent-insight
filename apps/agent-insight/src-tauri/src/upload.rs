//! 非同步上報：依 outbox 將 public 相容欄位送到 Ingest Service；一次請求一個 session。
//! 本模組不讀取 tool_result、thinking 與 session.category*，本機專用資料在結構上無法送出。
use crate::identity::Identity;
use crate::{db, queries};
use anyhow::Result;
use chrono::{Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

const MAX_MESSAGES: usize = 500;
const MAX_BYTES: usize = 8 * 1024 * 1024;
const BACKOFF_MAX: i64 = 900;
/// 服務端拒收的資料不會自己變好，隔一天再試（內容有異動時立即重試）
const REJECTED_WAIT: i64 = 86_400;

#[derive(Debug, PartialEq, Clone)]
pub enum Outcome {
    Sent,
    /// 401／403：Token invalid or identity mismatch
    Unauthorized,
    /// 409／422：這批資料不被接受
    Rejected(String),
    TooLarge,
    /// 連線失敗、5xx 等暫時性錯誤
    Transient(String),
}

pub fn classify(status: u16) -> Outcome {
    match status {
        200..=299 => Outcome::Sent,
        401 | 403 => Outcome::Unauthorized,
        409 => Outcome::Rejected("Data belongs to another user or computer (409)".into()),
        422 => Outcome::Rejected("Format not accepted (422)".into()),
        413 => Outcome::TooLarge,
        s => Outcome::Transient(format!("Ingest Service responded {s}")),
    }
}

pub fn send(client: &reqwest::blocking::Client, base_url: &str, token: &str, batch: &Value) -> Outcome {
    match client.post(format!("{base_url}/api/ingest/batch")).bearer_auth(token).json(batch).send() {
        Ok(r) => classify(r.status().as_u16()),
        // 不附帶 reqwest 的錯誤內容，避免把網址參數寫進狀態
        Err(e) => Outcome::Transient(if e.is_timeout() { "Connection timed out".into() } else { "Unable to connect".into() }),
    }
}

struct Batch {
    body: Value,
    entries: Vec<(String, String, i64)>,
}

fn one(conn: &Connection, sql: &str, p: impl rusqlite::Params) -> Result<Option<Map<String, Value>>> {
    Ok(queries::rows(conn, sql, p)?.pop())
}

fn boolean(m: &mut Map<String, Value>, key: &str) {
    let v = m.get(key).and_then(Value::as_i64).unwrap_or(0) != 0;
    m.insert(key.into(), v.into());
}

/// outbox 與 message 的 join 一律由 message 端出發（CROSS JOIN 固定順序），才用得到 outbox 主鍵
const PENDING_MESSAGES: &str = "FROM message m CROSS JOIN outbox o ON o.entity = 'message' AND o.entity_id = CAST(m.id AS TEXT)";

/// 本輪要送的 session：最近的對話優先，只送目前身分且已到重試時間的資料
fn pending_sessions(conn: &Connection, id: &Identity) -> Result<Vec<String>> {
    let sql = format!(
        "SELECT s.session_id FROM session s JOIN project p ON p.id = s.project_id
         WHERE p.hostname = ?2 AND p.os_user = ?3 AND (
           EXISTS (SELECT 1 FROM outbox o WHERE o.entity = 'session' AND o.entity_id = s.session_id AND o.sent_at IS NULL
                   AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= ?1))
           OR EXISTS (SELECT 1 {PENDING_MESSAGES} WHERE m.session_id = s.session_id AND o.sent_at IS NULL
                   AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= ?1)))
         ORDER BY s.last_ts DESC, s.session_id"
    );
    let ids = conn.prepare(&sql)?.query_map(params![db::now_iso(), id.hostname, id.os_user], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(ids)
}

fn build(conn: &Connection, id: &Identity, session_id: &str, max_messages: usize) -> Result<Batch> {
    let mut entries = Vec::new();
    // 未到重試時間的項目不列入本批，避免被擱置的資料拖累同一 session 的新資料
    let now = db::now_iso();
    if let Some(seq) = conn
        .query_row(
            "SELECT dirty_seq FROM outbox WHERE entity = 'session' AND entity_id = ?1 AND sent_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= ?2)",
            [session_id, now.as_str()],
            |r| r.get(0),
        )
        .optional()?
    {
        entries.push(("session".to_string(), session_id.to_string(), seq));
    }
    let mut session = one(
        conn,
        "SELECT s.session_id AS sessionId, s.source, p.folder_key AS folderKey, s.title, s.title_origin AS titleOrigin, s.first_ts AS firstTs,
                s.last_ts AS lastTs, s.is_subagent AS isSubagent, s.parent_session_id AS parentSessionId, s.agent_name AS agentName
         FROM session s JOIN project p ON p.id = s.project_id WHERE s.session_id = ?1",
        [session_id],
    )?
    .ok_or_else(|| anyhow::anyhow!("Session not found"))?;
    boolean(&mut session, "isSubagent");
    let project = one(
        conn,
        "SELECT p.source, p.folder_key AS folderKey, p.display_path AS displayPath FROM project p JOIN session s ON s.project_id = p.id WHERE s.session_id = ?1",
        [session_id],
    )?;

    let pending = queries::rows(
        conn,
        &format!(
            "SELECT m.id, o.dirty_seq AS seq {PENDING_MESSAGES} WHERE m.session_id = ?1 AND o.sent_at IS NULL
             AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= ?3) ORDER BY m.ts, m.id LIMIT ?2"
        ),
        params![session_id, max_messages as i64, now],
    )?;
    let mut messages = Vec::new();
    let mut bytes = 0;
    for p in pending {
        let mid = p["id"].as_i64().unwrap_or_default();
        let Some(mut m) = one(
            conn,
            "SELECT session_id AS sessionId, external_id AS externalId, role, ts, model, skill, request_id AS requestId, command, sidechain, source
             FROM message WHERE id = ?1",
            [mid],
        )?
        else {
            continue;
        };
        boolean(&mut m, "sidechain");
        let usage = one(
            conn,
            "SELECT input_tokens AS input, output_tokens AS output, cache_creation_tokens AS cacheCreation, cache_read_tokens AS cacheRead FROM usage WHERE message_id = ?1",
            [mid],
        )?;
        m.insert("usage".into(), usage.map_or(Value::Null, Value::Object));
        let parts = queries::rows(conn, "SELECT line_uuid AS lineUuid, content FROM message_part WHERE message_id = ?1 ORDER BY rowid", [mid])?;
        m.insert("parts".into(), parts.into_iter().map(Value::Object).collect::<Vec<_>>().into());
        let tools = queries::rows(
            conn,
            "SELECT tool_use_id AS toolUseId, name, file_path AS filePath, skill_name AS skillName, action_kind AS actionKind, input_text AS inputText
             FROM tool_call WHERE message_id = ?1 ORDER BY rowid",
            [mid],
        )?;
        m.insert("toolCalls".into(), tools.into_iter().map(Value::Object).collect::<Vec<_>>().into());
        let value = Value::Object(m);
        bytes += value.to_string().len();
        if bytes > MAX_BYTES && !messages.is_empty() {
            break;
        }
        messages.push(value);
        entries.push(("message".to_string(), mid.to_string(), p["seq"].as_i64().unwrap_or_default()));
    }
    let body = json!({
        "schemaVersion": 1, "hostname": id.hostname, "osUser": id.os_user,
        "projects": project.map(Value::Object).into_iter().collect::<Vec<_>>(),
        "sessions": [Value::Object(session)],
        "messages": messages,
    });
    Ok(Batch { body, entries })
}

/// 送出期間又有異動（dirty_seq 改變）的項目保持待送
fn mark_sent(conn: &mut Connection, entries: &[(String, String, i64)]) -> Result<()> {
    let tx = conn.transaction()?;
    let now = db::now_iso();
    for (entity, id, seq) in entries {
        tx.execute(
            "UPDATE outbox SET sent_at = ?4, attempts = 0, next_attempt_at = NULL, last_error = NULL WHERE entity = ?1 AND entity_id = ?2 AND dirty_seq = ?3",
            params![entity, id, seq, now],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub fn backoff_seconds(attempts: i64) -> i64 {
    (5i64 << (attempts - 1).clamp(0, 20)).min(BACKOFF_MAX)
}

fn postpone(conn: &mut Connection, entries: &[(String, String, i64)], error: &str, fixed_wait: Option<i64>) -> Result<()> {
    let tx = conn.transaction()?;
    for (entity, id, seq) in entries {
        let attempts: i64 = tx
            .query_row("SELECT attempts FROM outbox WHERE entity = ?1 AND entity_id = ?2", [entity, id], |r| r.get(0))
            .optional()?
            .unwrap_or(0)
            + 1;
        let next = db::iso(Utc::now() + Duration::seconds(fixed_wait.unwrap_or_else(|| backoff_seconds(attempts))));
        tx.execute(
            "UPDATE outbox SET attempts = ?4, next_attempt_at = ?5, last_error = ?6 WHERE entity = ?1 AND entity_id = ?2 AND dirty_seq = ?3",
            params![entity, id, seq, attempts, next, error],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// 連線恢復時，讓因暫時性錯誤延後的項目立即重送；被服務端拒收而長時間擱置者不提前
pub fn retry_now(conn: &Connection) -> Result<()> {
    let transient_limit = db::iso(Utc::now() + Duration::seconds(BACKOFF_MAX));
    conn.execute("UPDATE outbox SET next_attempt_at = NULL WHERE sent_at IS NULL AND attempts > 0 AND next_attempt_at <= ?1", [transient_limit])?;
    Ok(())
}

#[derive(Debug, PartialEq)]
pub enum Cycle {
    /// 沒有待送項目（或都在等待重試）
    Idle,
    Unauthorized,
    Transient,
}

/// 把目前可送的項目送完；遇到身分或連線問題就停下來
pub fn run(conn: &mut Connection, id: &Identity, send: &dyn Fn(&Value) -> Outcome, keep_going: &dyn Fn() -> bool) -> Result<Cycle> {
    for session_id in pending_sessions(conn, id)? {
        let mut limit = MAX_MESSAGES;
        loop {
            if !keep_going() {
                return Ok(Cycle::Idle);
            }
            let batch = build(conn, id, &session_id, limit)?;
            if batch.entries.is_empty() {
                break;
            }
            let count = batch.body["messages"].as_array().map_or(0, Vec::len);
            match send(&batch.body) {
                Outcome::Sent => {
                    mark_sent(conn, &batch.entries)?;
                    db::set_setting(conn, "upload.lastAt", &db::now_iso())?;
                    db::set_setting(conn, "upload.lastError", "")?;
                    limit = MAX_MESSAGES;
                }
                Outcome::Unauthorized => {
                    db::set_setting(conn, "upload.lastError", "Token invalid or identity mismatch")?;
                    return Ok(Cycle::Unauthorized);
                }
                Outcome::TooLarge if count > 1 => limit = count / 2,
                Outcome::TooLarge => {
                    // 只擱置這一筆訊息，同一 session 的其他資料繼續送
                    let why = "Item exceeds the server size limit";
                    db::set_setting(conn, "upload.lastError", why)?;
                    let mut bad = batch.entries;
                    if bad.iter().any(|e| e.0 == "message") {
                        bad.retain(|e| e.0 == "message");
                    }
                    postpone(conn, &bad, why, Some(REJECTED_WAIT))?;
                    limit = MAX_MESSAGES;
                }
                Outcome::Rejected(why) => {
                    db::set_setting(conn, "upload.lastError", &why)?;
                    set_aside(conn, &session_id, batch.entries, &why)?;
                    break;
                }
                Outcome::Transient(why) => {
                    db::set_setting(conn, "upload.lastError", &why)?;
                    postpone(conn, &batch.entries, &why, None)?;
                    return Ok(Cycle::Transient);
                }
            }
        }
    }
    Ok(Cycle::Idle)
}

/// 身分衝突：整個 session 擱置，避免重複送同一批
fn set_aside(conn: &mut Connection, session_id: &str, mut entries: Vec<(String, String, i64)>, why: &str) -> Result<()> {
    for r in queries::rows(conn, &format!("SELECT o.entity_id AS id, o.dirty_seq AS seq {PENDING_MESSAGES} WHERE m.session_id = ?1 AND o.sent_at IS NULL"), [session_id])? {
        entries.push(("message".into(), r["id"].as_str().unwrap_or_default().to_string(), r["seq"].as_i64().unwrap_or_default()));
    }
    entries.sort();
    entries.dedup();
    postpone(conn, &entries, why, Some(REJECTED_WAIT))
}

/// 唯讀同步單價、模型對應與保存期限。整批替換，任何一筆格式不符就保留舊快取。
pub fn apply_pricing(conn: &mut Connection, data: &Value) -> Result<()> {
    let text = |v: &Value| v.as_str().map(str::to_string).ok_or_else(|| anyhow::anyhow!("Invalid price data format"));
    let number = |v: &Value| text(v)?.parse::<f64>().map_err(anyhow::Error::from);
    let list = |k: &str| data[k].as_array().ok_or_else(|| anyhow::anyhow!("Invalid price data format"));
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM model_price_cache", [])?;
    for p in list("prices")? {
        tx.execute(
            "INSERT OR REPLACE INTO model_price_cache VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![text(&p["model"])?, number(&p["inputPerMtok"])?, number(&p["outputPerMtok"])?, number(&p["cacheWritePerMtok"])?,
                number(&p["cacheReadPerMtok"])?, text(&p["currency"])?, text(&p["effectiveFrom"])?],
        )?;
    }
    tx.execute("DELETE FROM model_alias_cache", [])?;
    for a in list("aliases")? {
        tx.execute("INSERT OR REPLACE INTO model_alias_cache VALUES (?1,?2,?3)", params![text(&a["model"])?, a["pricedAs"].as_str(), text(&a["effectiveFrom"])?])?;
    }
    if let Some(days) = data["retention"]["detailDays"].as_i64().filter(|d| (1..=3650).contains(d)) {
        tx.execute("UPDATE retention_setting SET detail_days = ?1 WHERE id = 1", [days])?;
    }
    db::set_setting(&tx, "pricing.version", data["version"].as_str().unwrap_or(""))?;
    db::set_setting(&tx, "pricing.syncedAt", &db::now_iso())?;
    tx.commit()?;
    Ok(())
}

/// 失敗時回傳分類結果，讓呼叫端能分辨 Token 失效與暫時性錯誤
pub fn fetch_pricing(client: &reqwest::blocking::Client, base_url: &str, token: &str) -> std::result::Result<Value, Outcome> {
    let failed = |why: &str| Outcome::Transient(format!("Price sync failed ({why})"));
    let r = client.get(format!("{base_url}/api/ingest/pricing")).bearer_auth(token).send().map_err(|_| failed("unable to connect"))?;
    match classify(r.status().as_u16()) {
        Outcome::Sent => r.json().map_err(|_| failed("invalid response format")),
        Outcome::Unauthorized => Err(Outcome::Unauthorized),
        _ => Err(failed(&r.status().as_u16().to_string())),
    }
}
