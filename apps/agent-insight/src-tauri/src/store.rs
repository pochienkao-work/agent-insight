//! 把解析事件寫入本機 SQLite。全部冪等；只有上報相容資料真的改變時才標記 outbox。
//! 工具執行結果、thinking 寫在獨立資料表，永遠不進 outbox。
use crate::db;
use crate::identity::Identity;
use crate::privacy::{mask::mask_text, tool_input::tool_input_text, truncate_chars, LOCAL_CONTENT_LIMIT};
use crate::sources::{Assistant, Event, ToolCall, Usage};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};

pub const KEEP_RESULTS_KEY: &str = "keep.toolResults";
pub const KEEP_THINKING_KEY: &str = "keep.thinking";

#[derive(Serialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IngestStats {
    pub assistant_fragments: u64,
    pub messages_new: u64,
    pub prompts_new: u64,
    pub usage_new: u64,
    pub tool_calls_new: u64,
    pub parts_new: u64,
    pub invalid_lines: u64,
    pub ignored_lines: u64,
    /// 本次讀到新資料的 session（只供重算任務類別，不對外）
    #[serde(skip)]
    pub sessions: HashSet<String>,
}

impl IngestStats {
    pub fn add(&mut self, o: &IngestStats) {
        self.assistant_fragments += o.assistant_fragments;
        self.messages_new += o.messages_new;
        self.prompts_new += o.prompts_new;
        self.usage_new += o.usage_new;
        self.tool_calls_new += o.tool_calls_new;
        self.parts_new += o.parts_new;
        self.invalid_lines += o.invalid_lines;
        self.ignored_lines += o.ignored_lines;
        self.sessions.extend(o.sessions.iter().cloned());
    }
}

/// 保存期限與本機保存開關
pub struct Policy {
    /// 早於此時間的指令參數、工具結果與 thinking 一律不寫入
    pub cutoff: String,
    /// Some(啟用時間)＝開啟；只保存啟用之後的紀錄
    pub results_since: Option<String>,
    pub thinking_since: Option<String>,
}

impl Policy {
    pub fn load(conn: &Connection) -> Result<Policy> {
        let days: i64 = conn.query_row("SELECT detail_days FROM retention_setting WHERE id = 1", [], |r| r.get(0))?;
        let since = |k: &str| -> Result<Option<String>> { Ok(db::get_setting(conn, k)?.filter(|v| !v.is_empty())) };
        Ok(Policy {
            cutoff: db::iso(chrono::Utc::now() - chrono::Duration::days(days)),
            results_since: since(KEEP_RESULTS_KEY)?,
            thinking_since: since(KEEP_THINKING_KEY)?,
        })
    }
    fn keeps(&self, since: &Option<String>, ts: &str) -> bool {
        since.as_deref().is_some_and(|s| ts >= s) && ts >= self.cutoff.as_str()
    }
}

/// 開啟時記下時間點（只保存之後的紀錄）；關閉即停止保存新資料。只存本機
pub fn set_keep(conn: &Connection, key: &str, enabled: bool) -> Result<()> {
    let current = db::get_setting(conn, key)?.unwrap_or_default();
    match (enabled, current.is_empty()) {
        (true, true) => db::set_setting(conn, key, &db::now_iso()),
        (true, false) => Ok(()),
        (false, _) => db::set_setting(conn, key, ""),
    }
}

/// 到期只清內容，保留事件與統計
pub fn purge_expired(conn: &Connection, policy: &Policy) -> Result<()> {
    let c = &policy.cutoff;
    conn.execute("UPDATE tool_call SET input_text = NULL WHERE input_text IS NOT NULL AND message_id IN (SELECT id FROM message WHERE ts < ?1)", [c])?;
    conn.execute("UPDATE tool_result SET content = NULL, truncated = 0 WHERE content IS NOT NULL AND tool_use_id IN (SELECT t.tool_use_id FROM tool_call t JOIN message m ON m.id = t.message_id WHERE m.ts < ?1)", [c])?;
    conn.execute("UPDATE thinking SET content = NULL, truncated = 0 WHERE content IS NOT NULL AND message_id IN (SELECT id FROM message WHERE ts < ?1)", [c])?;
    conn.execute("UPDATE message SET thinking_state = 'expired' WHERE thinking_state = 'captured' AND ts < ?1", [c])?;
    Ok(())
}

pub fn mark_dirty(conn: &Connection, entity: &str, id: &str) -> Result<()> {
    conn.prepare_cached(
        "INSERT INTO outbox (entity, entity_id, dirty_seq) VALUES (?1, ?2, 1)
         ON CONFLICT (entity, entity_id) DO UPDATE SET dirty_seq = dirty_seq + 1, sent_at = NULL, attempts = 0, next_attempt_at = NULL, last_error = NULL",
    )?
    .execute([entity, id])?;
    Ok(())
}

pub struct Ctx<'a> {
    pub source: &'a str,
    pub folder_key: &'a str,
    /// 檔案位於 subagents 目錄之下
    pub subagent_file: bool,
    pub identity: &'a Identity,
}

#[derive(Default)]
struct Msg {
    role: &'static str,
    ts: String,
    model: Option<String>,
    skill: Option<String>,
    request_id: Option<String>,
    command: Option<String>,
    sidechain: bool,
    usage: Option<Usage>,
    tools: Vec<ToolCall>,
    parts: Vec<(String, String)>,
    thoughts: Vec<(String, String)>,
    saw_assistant: bool,
}

#[derive(Default)]
struct Sess {
    first: Option<String>,
    last: Option<String>,
    title: Option<(String, bool)>,
}

impl Sess {
    fn touch(&mut self, ts: &str) {
        if self.first.as_deref().is_none_or(|f| ts < f) {
            self.first = Some(ts.into());
        }
        if self.last.as_deref().is_none_or(|l| ts > l) {
            self.last = Some(ts.into());
        }
    }
}

const SYNTHETIC_MODEL: &str = "<synthetic>";
const TITLE_LIMIT: usize = 80;

fn clean_text(s: &str) -> String {
    mask_text(&s.replace('\0', ""))
}

/// 呼叫端負責交易，讓資料與掃描進度一起提交
pub fn ingest(conn: &Connection, ctx: &Ctx, events: Vec<Event>, policy: &Policy) -> Result<IngestStats> {
    let mut stats = IngestStats::default();
    let mut sessions: BTreeMap<String, Sess> = BTreeMap::new();
    let mut messages: Vec<((String, String), Msg)> = Vec::new();
    let mut index: HashMap<(String, String), usize> = HashMap::new();
    let mut backfills = Vec::new();
    let mut session_titles = Vec::new();
    let mut subagents = Vec::new();
    let mut results = Vec::new();
    let mut display_path: Option<String> = None;

    fn slot<'a>(messages: &'a mut Vec<((String, String), Msg)>, index: &mut HashMap<(String, String), usize>, key: (String, String)) -> &'a mut Msg {
        let i = *index.entry(key.clone()).or_insert_with(|| {
            messages.push((key, Msg::default()));
            messages.len() - 1
        });
        &mut messages[i].1
    }

    for ev in events {
        match ev {
            Event::Invalid => stats.invalid_lines += 1,
            Event::Ignored => stats.ignored_lines += 1,
            Event::Title { session_id, title, custom } => {
                let s = sessions.entry(session_id).or_default();
                if !(s.title.as_ref().is_some_and(|t| t.1) && !custom) {
                    s.title = Some((clean_text(&title), custom));
                }
            }
            Event::Backfill { session_id, message_id, model, usage } => backfills.push((session_id, message_id, model, usage)),
            Event::SessionTitle { session_id, title } => session_titles.push((session_id, title)),
            Event::Subagent { session_id, parent_session_id, agent_name } => subagents.push((session_id, parent_session_id, agent_name)),
            Event::ToolResult { tool_use_id, content, is_error } => results.push((tool_use_id, content, is_error)),
            Event::Prompt(p) => {
                // 子 Agent 內的 user 行是派工指示，不是使用者提問
                let Some(ts) = db::normalize_ts(&p.ts).filter(|_| !(p.sidechain || ctx.subagent_file) || p.keep_sidechain) else {
                    stats.ignored_lines += 1;
                    continue;
                };
                display_path = display_path.or(p.cwd);
                sessions.entry(p.session_id.clone()).or_default().touch(&ts);
                let m = slot(&mut messages, &mut index, (p.session_id, p.line_uuid.clone()));
                if m.role.is_empty() {
                    m.role = "user";
                    m.ts = ts;
                    m.command = p.command;
                    m.sidechain = p.sidechain;
                    m.parts.push((p.line_uuid, clean_text(&p.text)));
                }
            }
            Event::Assistant(a) => {
                let Assistant { session_id, line_uuid, message_id, ts, cwd, model, request_id, skill, sidechain, usage, text, tool_calls, thinking } = *a;
                let Some(ts) = db::normalize_ts(&ts) else {
                    stats.ignored_lines += 1;
                    continue;
                };
                stats.assistant_fragments += 1;
                display_path = display_path.or(cwd);
                sessions.entry(session_id.clone()).or_default().touch(&ts);
                let m = slot(&mut messages, &mut index, (session_id, message_id));
                m.role = "assistant";
                m.saw_assistant = true;
                if m.ts.is_empty() || ts < m.ts {
                    m.ts = ts;
                }
                m.model = m.model.take().or(model);
                m.skill = m.skill.take().or(skill);
                m.request_id = m.request_id.take().or(request_id);
                m.usage = m.usage.or(usage);
                m.sidechain |= sidechain || ctx.subagent_file;
                for t in tool_calls {
                    match m.tools.iter_mut().find(|x| x.tool_use_id == t.tool_use_id) {
                        Some(x) => *x = t,
                        None => m.tools.push(t),
                    }
                }
                if !text.is_empty() {
                    m.parts.push((line_uuid.clone(), clean_text(&text)));
                }
                if let Some(th) = thinking {
                    m.thoughts.push((line_uuid, th));
                }
            }
        }
    }

    stats.sessions.extend(sessions.keys().cloned());
    stats.sessions.extend(messages.iter().map(|m| m.0 .0.clone()));
    stats.sessions.extend(subagents.iter().map(|s| s.0.clone()));

    if !sessions.is_empty() {
        let id = ctx.identity;
        conn.execute(
            "INSERT INTO project (hostname, os_user, source, folder_key, display_path) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (hostname, os_user, source, folder_key) DO UPDATE SET display_path = coalesce(project.display_path, excluded.display_path)",
            params![id.hostname, id.os_user, ctx.source, ctx.folder_key, display_path],
        )?;
        let project_id: i64 = conn.query_row(
            "SELECT id FROM project WHERE hostname = ?1 AND os_user = ?2 AND source = ?3 AND folder_key = ?4",
            params![id.hostname, id.os_user, ctx.source, ctx.folder_key],
            |r| r.get(0),
        )?;
        for (sid, s) in &sessions {
            let (title, origin) = match &s.title {
                Some((t, custom)) => (Some(t.as_str()), Some(if *custom { "custom" } else { "ai" })),
                None => (None, None),
            };
            let changed = conn.execute(
                "INSERT INTO session (session_id, project_id, title, title_origin, first_ts, last_ts, source) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT (session_id) DO UPDATE SET
                   title = CASE WHEN excluded.title IS NULL OR (session.title_origin = 'custom' AND excluded.title_origin IS NOT 'custom') THEN session.title ELSE excluded.title END,
                   title_origin = CASE WHEN excluded.title IS NULL OR (session.title_origin = 'custom' AND excluded.title_origin IS NOT 'custom') THEN session.title_origin ELSE excluded.title_origin END,
                   first_ts = min(coalesce(session.first_ts, excluded.first_ts), coalesce(excluded.first_ts, session.first_ts)),
                   last_ts = max(coalesce(session.last_ts, excluded.last_ts), coalesce(excluded.last_ts, session.last_ts))
                 WHERE (excluded.title IS NOT NULL AND excluded.title IS NOT session.title
                        AND NOT (session.title_origin IS 'custom' AND excluded.title_origin IS NOT 'custom'))
                    OR (excluded.first_ts IS NOT NULL AND (session.first_ts IS NULL OR excluded.first_ts < session.first_ts))
                    OR (excluded.last_ts IS NOT NULL AND (session.last_ts IS NULL OR excluded.last_ts > session.last_ts))",
                params![sid, project_id, title, origin, s.first, s.last, ctx.source],
            )?;
            if changed > 0 {
                mark_dirty(conn, "session", sid)?;
            }
        }
    }

    for ((session_id, external_id), m) in messages {
        let found: Option<i64> = conn
            .prepare_cached("SELECT id FROM message WHERE session_id = ?1 AND external_id = ?2")?
            .query_row([&session_id, &external_id], |r| r.get(0))
            .optional()?;
        let mut dirty = false;
        let mid = match found {
            Some(mid) => {
                dirty |= conn
                    .prepare_cached(
                        "UPDATE message SET ts = min(ts, ?2), model = coalesce(model, ?3), skill = coalesce(skill, ?4), request_id = coalesce(request_id, ?5),
                           command = coalesce(command, ?6), sidechain = max(sidechain, ?7)
                         WHERE id = ?1 AND (?2 < ts OR (model IS NULL AND ?3 IS NOT NULL) OR (skill IS NULL AND ?4 IS NOT NULL)
                           OR (request_id IS NULL AND ?5 IS NOT NULL) OR (command IS NULL AND ?6 IS NOT NULL) OR sidechain < ?7)",
                    )?
                    .execute(params![mid, m.ts, m.model, m.skill, m.request_id, m.command, m.sidechain])?
                    > 0;
                mid
            }
            None => {
                conn.prepare_cached(
                    "INSERT INTO message (session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                )?
                .execute(params![session_id, external_id, m.role, m.ts, m.model, m.skill, m.request_id, m.command, m.sidechain, ctx.source])?;
                stats.messages_new += 1;
                if m.role == "user" && !m.sidechain {
                    stats.prompts_new += 1;
                }
                dirty = true;
                conn.last_insert_rowid()
            }
        };
        if let Some(u) = m.usage.filter(|_| m.model.as_deref() != Some(SYNTHETIC_MODEL)) {
            let added = insert_usage(conn, ctx.source, mid, u)?;
            stats.usage_new += added as u64;
            dirty |= added;
        }
        for t in &m.tools {
            let input = t.input.as_ref().filter(|_| m.ts >= policy.cutoff).and_then(|v| tool_input_text(&t.name, v));
            let n = conn
                .prepare_cached(
                    "INSERT INTO tool_call (tool_use_id, message_id, name, file_path, skill_name, action_kind, input_text) VALUES (?1,?2,?3,?4,?5,?6,?7)
                     ON CONFLICT (tool_use_id) DO UPDATE SET file_path = coalesce(tool_call.file_path, excluded.file_path),
                       action_kind = coalesce(tool_call.action_kind, excluded.action_kind), input_text = coalesce(tool_call.input_text, excluded.input_text)
                     WHERE (tool_call.file_path IS NULL AND excluded.file_path IS NOT NULL) OR (tool_call.action_kind IS NULL AND excluded.action_kind IS NOT NULL)
                        OR (tool_call.input_text IS NULL AND excluded.input_text IS NOT NULL)",
                )?
                .execute(params![t.tool_use_id, mid, t.name, t.file_path, t.skill_name, t.action_kind, input])?;
            stats.tool_calls_new += n as u64;
            dirty |= n > 0;
        }
        for (uuid, text) in &m.parts {
            let n = conn
                .prepare_cached("INSERT OR IGNORE INTO message_part (message_id, line_uuid, content) VALUES (?1, ?2, ?3)")?
                .execute(params![mid, uuid, text])?;
            stats.parts_new += n as u64;
            dirty |= n > 0;
        }
        if m.saw_assistant && policy.keeps(&policy.thinking_since, &m.ts) {
            for (uuid, text) in &m.thoughts {
                let (content, truncated) = truncate_chars(&clean_text(text), LOCAL_CONTENT_LIMIT);
                conn.execute(
                    "INSERT OR IGNORE INTO thinking (message_id, line_uuid, content, truncated) VALUES (?1, ?2, ?3, ?4)",
                    params![mid, uuid, content, truncated],
                )?;
            }
            // 同一則訊息分多行寫入：已有內容就不會退回「未提供」
            conn.execute(
                "UPDATE message SET thinking_state = CASE WHEN EXISTS (SELECT 1 FROM thinking WHERE message_id = ?1) THEN 'captured' ELSE 'not_provided' END WHERE id = ?1",
                [mid],
            )?;
        }
        if dirty {
            mark_dirty(conn, "message", &mid.to_string())?;
        }
    }

    for (tool_use_id, content, is_error) in results {
        if policy.results_since.is_none() {
            break;
        }
        let ts: Option<String> = conn
            .prepare_cached("SELECT m.ts FROM tool_call t JOIN message m ON m.id = t.message_id WHERE t.tool_use_id = ?1")?
            .query_row([&tool_use_id], |r| r.get(0))
            .optional()?;
        if ts.is_some_and(|ts| policy.keeps(&policy.results_since, &ts)) {
            let (content, truncated) = truncate_chars(&clean_text(&content), LOCAL_CONTENT_LIMIT);
            conn.execute(
                "INSERT OR IGNORE INTO tool_result (tool_use_id, content, truncated, is_error, captured_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![tool_use_id, content, truncated, is_error, db::now_iso()],
            )?;
        }
    }

    for (sid, ext, model, usage) in backfills {
        let found: Option<i64> = conn
            .query_row("SELECT id FROM message WHERE session_id = ?1 AND external_id = ?2 AND source = ?3", [&sid, &ext, &ctx.source.to_string()], |r| r.get(0))
            .optional()?;
        let Some(mid) = found else { continue };
        let mut dirty = conn.execute("UPDATE message SET model = ?2 WHERE id = ?1 AND model IS NULL AND ?2 IS NOT NULL", params![mid, model])? > 0;
        if let Some(u) = usage {
            let added = insert_usage(conn, ctx.source, mid, u)?;
            stats.usage_new += added as u64;
            dirty |= added;
        }
        if dirty {
            mark_dirty(conn, "message", &mid.to_string())?;
        }
    }

    for (sid, parent, name) in subagents {
        let name = name.map(|n| clean_text(&n));
        let changed = conn.execute(
            "UPDATE session SET is_subagent = 1, parent_session_id = ?2, agent_name = ?3 WHERE session_id = ?1 AND source = ?4
               AND (is_subagent = 0 OR parent_session_id IS NOT ?2 OR agent_name IS NOT ?3)",
            params![sid, parent, name, ctx.source],
        )?;
        if changed > 0 {
            mark_dirty(conn, "session", &sid)?;
        }
        let ids: Vec<i64> = conn
            .prepare("UPDATE message SET sidechain = 1 WHERE session_id = ?1 AND sidechain = 0 RETURNING id")?
            .query_map([&sid], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for id in ids {
            mark_dirty(conn, "message", &id.to_string())?;
        }
    }

    for (sid, title) in session_titles {
        let mut title = clean_text(&title);
        if title.chars().count() > TITLE_LIMIT {
            title = title.chars().take(TITLE_LIMIT - 1).chain(['…']).collect();
        }
        if title.is_empty() {
            continue;
        }
        let changed = conn.execute(
            "UPDATE session SET title = ?2, title_origin = 'ai' WHERE session_id = ?1 AND source = ?3 AND title_origin IS NOT 'custom' AND title IS NOT ?2",
            params![sid, title, ctx.source],
        )?;
        if changed > 0 {
            mark_dirty(conn, "session", &sid)?;
        }
    }
    Ok(stats)
}

/// 每則訊息一筆。Antigravity 重試中的生成會累加，取較大值；其他來源以第一次為準
fn insert_usage(conn: &Connection, source: &str, mid: i64, u: Usage) -> Result<bool> {
    let conflict = if source == "antigravity" {
        "DO UPDATE SET input_tokens = max(input_tokens, excluded.input_tokens), output_tokens = max(output_tokens, excluded.output_tokens),
           cache_read_tokens = max(cache_read_tokens, excluded.cache_read_tokens)
         WHERE excluded.input_tokens > usage.input_tokens OR excluded.output_tokens > usage.output_tokens OR excluded.cache_read_tokens > usage.cache_read_tokens"
    } else {
        "DO NOTHING"
    };
    let sql = format!(
        "INSERT INTO usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens) VALUES (?1,?2,?3,?4,?5) ON CONFLICT (message_id) {conflict}"
    );
    Ok(conn.prepare_cached(&sql)?.execute(params![mid, u.input, u.output, u.cache_creation, u.cache_read])? > 0)
}
