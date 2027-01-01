//! Codex（CLI、VS Code 擴充）rollout 紀錄：~/.codex/sessions/**/rollout-*.jsonl(.zst)。
//! 一個 token_count 對應一次模型呼叫。input_tokens 含快取、output_tokens 含 reasoning。
//! 本機實測：reasoning 只有 encrypted_content，因此 thinking 一律「未提供」。
use super::common::{action_kind, n, patch_file_paths, s, skill_name_in_text, walk_files};
use super::{Adapter, Assistant, Event, Parsed, Prompt, ReadMode, SourceFile, ToolCall, Usage};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

pub static ADAPTER: Adapter = Adapter { id: "codex", mode: ReadMode::Whole, discover, parse_line: None, parse_file: Some(parse_file) };

/// 由 Codex 自動注入、不是使用者提問
fn is_injected(text: &str) -> bool {
    let t = text.trim_start();
    if t.starts_with("# AGENTS.md instructions") {
        return true;
    }
    let Some(rest) = t.strip_prefix('<') else { return false };
    let end = rest.find(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')).unwrap_or(rest.len());
    let tag = &rest[..end];
    let closed = matches!(rest[end..].chars().next(), Some(' ' | '>'));
    closed
        && tag.starts_with(|c: char| c.is_ascii_lowercase())
        && (["skill", "user_instructions", "environment_context", "recommended_plugins", "turn_aborted"].contains(&tag) || tag.contains('_'))
}

fn injected_skill(text: &str) -> Option<String> {
    let t = text.trim_start();
    if !(t.starts_with("<skill>") || t.starts_with("<skill ")) {
        return None;
    }
    let rest = &t[t.find("<name>")? + 6..];
    let name = rest[..rest.find('<')?].trim();
    (!name.is_empty() && !name.contains(char::is_whitespace)).then(|| name.to_string())
}

/// 提問開頭的斜線指令；名稱後須為空白或結尾，避免把路徑誤判
fn slash_command(text: &str) -> Option<String> {
    let rest = text.trim_start().strip_prefix('/')?;
    let name = rest.split(char::is_whitespace).next()?;
    let ok = name.starts_with(|c: char| c.is_ascii_alphabetic()) && name.chars().all(|c| c.is_ascii_alphanumeric() || "_:.-".contains(c));
    ok.then(|| name.to_string())
}

fn text_of(content: &Value) -> String {
    content.as_array().into_iter().flatten().filter_map(|c| s(&c["text"])).collect::<Vec<_>>().join("\n")
}

fn output_text(v: &Value) -> String {
    match v {
        Value::String(t) => t.clone(),
        Value::Array(_) => text_of(v),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// apply_patch（或包裝在其他工具內的 patch）變更的第一個檔案
fn patch_path(name: &str, args: &str) -> Option<String> {
    if name != "apply_patch" && !args.contains("*** Begin Patch") {
        return None;
    }
    fn strings(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::String(t) => out.push(t.clone()),
            Value::Array(a) => a.iter().for_each(|x| strings(x, out)),
            Value::Object(o) => o.values().for_each(|x| strings(x, out)),
            _ => {}
        }
    }
    let mut texts = vec![args.to_string()];
    match serde_json::from_str::<Value>(args) {
        Ok(v) => strings(&v, &mut texts),
        Err(_) => texts.push(args.replace("\\r\\n", "\n").replace("\\n", "\n")),
    }
    texts.iter().find_map(|t| patch_file_paths(t).into_iter().next())
}

pub fn group_key_of_cwd(cwd: Option<&str>) -> String {
    match cwd {
        Some(c) if !c.is_empty() => c.encode_utf16().map(|u| char::from_u32(u as u32).filter(char::is_ascii_alphanumeric).unwrap_or('-')).collect(),
        _ => "(unknown)".into(),
    }
}

fn usage(u: &Value) -> Usage {
    let cached = n(&u["cached_input_tokens"]);
    let write = n(&u["cache_write_input_tokens"]);
    Usage { input: (n(&u["input_tokens"]) - cached - write).max(0), output: n(&u["output_tokens"]), cache_creation: write, cache_read: cached }
}

fn parse_file(content: &[u8], file: &SourceFile) -> Parsed {
    let mut events = Vec::new();
    let (mut rid, mut sid, mut cwd, mut model): (Option<String>, Option<String>, Option<String>, Option<String>) = Default::default();
    let mut sidechain = false;
    let mut prev_total: Option<i64> = None;
    let mut texts: Vec<String> = Vec::new();
    let mut tools: Vec<ToolCall> = Vec::new();
    let mut pending_ts: Option<String> = None;
    let mut offset = 0usize;

    for raw in content.split(|&b| b == b'\n') {
        let start = offset;
        offset += raw.len() + 1;
        let line = String::from_utf8_lossy(raw);
        if line.trim().is_empty() {
            continue;
        }
        let Some(o) = serde_json::from_str::<Value>(line.trim()).ok().filter(Value::is_object) else {
            events.push(Event::Invalid);
            continue;
        };
        let p = &o["payload"];
        let ts = s(&o["timestamp"]);
        let ordinal = match &o["ordinal"] {
            Value::Null => start.to_string(),
            Value::String(t) => t.clone(),
            v => v.to_string(),
        };
        let kind = p["type"].as_str().unwrap_or("");
        let mut handled = false;
        match o["type"].as_str() {
            Some("session_meta") => {
                rid = s(&p["id"]).map(Into::into).or(rid);
                sid = s(&p["session_id"]).map(Into::into).or_else(|| rid.clone());
                cwd = s(&p["cwd"]).map(Into::into).or(cwd);
                sidechain = p["source"].as_object().is_some_and(|m| m.contains_key("subagent"));
                handled = true;
            }
            Some("turn_context") => {
                model = s(&p["model"]).map(Into::into).or(model);
                cwd = s(&p["cwd"]).map(Into::into).or(cwd);
                handled = true;
            }
            Some("response_item") => {
                let (Some(ts), Some(r), Some(session)) = (ts, rid.as_deref(), sid.as_deref()) else {
                    events.push(Event::Ignored);
                    continue;
                };
                match (kind, p["role"].as_str()) {
                    ("message", Some("user")) => {
                        let text = text_of(&p["content"]);
                        if let Some(skill) = injected_skill(&text) {
                            tools.push(ToolCall { tool_use_id: format!("{r}:skill:{ordinal}"), name: "skill".into(), skill_name: Some(skill), ..Default::default() });
                            pending_ts.get_or_insert_with(|| ts.into());
                            handled = true;
                        } else if !text.is_empty() && !is_injected(&text) {
                            events.push(Event::Prompt(Prompt {
                                session_id: session.into(),
                                line_uuid: format!("{r}:{ordinal}"),
                                ts: ts.into(),
                                cwd: cwd.clone(),
                                sidechain,
                                command: slash_command(&text),
                                text,
                                keep_sidechain: false,
                            }));
                            handled = true;
                        }
                    }
                    ("message", Some("assistant")) => {
                        let text = text_of(&p["content"]);
                        if !text.is_empty() {
                            texts.push(text);
                        }
                        pending_ts.get_or_insert_with(|| ts.into());
                        handled = true;
                    }
                    ("function_call" | "custom_tool_call", _) => {
                        if let (Some(name), Some(id)) = (s(&p["name"]), s(&p["call_id"]).or_else(|| s(&p["id"]))) {
                            let args = if p["arguments"].is_null() { &p["input"] } else { &p["arguments"] };
                            let args = match args {
                                Value::String(t) => t.clone(),
                                Value::Null => String::new(),
                                v => v.to_string(),
                            };
                            tools.push(ToolCall {
                                tool_use_id: format!("{r}:{id}"),
                                name: name.into(),
                                file_path: patch_path(name, &args),
                                skill_name: skill_name_in_text(&args),
                                action_kind: action_kind(name, &Value::String(args.clone())),
                                input: (!args.is_empty()).then(|| Value::String(args)),
                            });
                        }
                        pending_ts.get_or_insert_with(|| ts.into());
                        handled = true;
                    }
                    ("function_call_output" | "custom_tool_call_output", _) => {
                        // 沒有 call_id 的結果無法對應到呼叫
                        if let Some(id) = s(&p["call_id"]) {
                            events.push(Event::ToolResult { tool_use_id: format!("{r}:{id}"), content: output_text(&p["output"]), is_error: false });
                            handled = true;
                        }
                    }
                    _ => {}
                }
            }
            Some("event_msg") if kind == "token_count" && p["info"].is_object() => {
                if let (Some(ts), Some(r), Some(session)) = (ts, rid.as_deref(), sid.as_deref()) {
                    let total = p["info"]["total_token_usage"]["total_tokens"].as_i64();
                    let last = &p["info"]["last_token_usage"];
                    // 同一個累計值會重複出現，只在改變時記一次
                    if last.is_object() && (total.is_none() || total != prev_total) {
                        prev_total = total.or(prev_total);
                        let id = format!("{r}:{ordinal}");
                        events.push(Event::Assistant(Box::new(Assistant {
                            session_id: session.into(),
                            line_uuid: id.clone(),
                            message_id: id,
                            ts: pending_ts.take().unwrap_or_else(|| ts.into()),
                            cwd: cwd.clone(),
                            model: model.clone(),
                            sidechain,
                            usage: Some(usage(last)),
                            text: std::mem::take(&mut texts).join("\n"),
                            tool_calls: std::mem::take(&mut tools),
                            ..Default::default()
                        })));
                        handled = true;
                    }
                }
            }
            _ => {}
        }
        if !handled {
            events.push(Event::Ignored);
        }
    }

    // 標題來自 session_index.jsonl；只在本次有提問或回應時附上
    let has_content = events.iter().any(|e| matches!(e, Event::Prompt(_) | Event::Assistant(_)));
    if let (Some(session), true, Some(titles)) = (sid.as_ref(), has_content, file.session_titles.as_ref()) {
        if let Some(title) = rid.as_ref().and_then(|r| titles.get(r)).or_else(|| titles.get(session)) {
            events.push(Event::Title { session_id: session.clone(), title: title.clone(), custom: false });
        }
    }
    Parsed { events, group_key: Some(group_key_of_cwd(cwd.as_deref())), incomplete: false }
}

fn read_titles(path: &Path) -> HashMap<String, String> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    text.lines()
        .filter_map(|l| serde_json::from_str::<Value>(l.trim()).ok())
        .filter_map(|o| Some((s(&o["id"])?.to_string(), s(&o["thread_name"]).map(str::trim).filter(|t| !t.is_empty())?.to_string())))
        .collect()
}

fn discover(root: &Path) -> Vec<SourceFile> {
    let files = walk_files(root, &|n| n.starts_with("rollout-") && (n.ends_with(".jsonl") || n.ends_with(".jsonl.zst")));
    let titles = root.parent().filter(|_| !files.is_empty()).map(|p| Arc::new(read_titles(&p.join("session_index.jsonl"))));
    files
        .into_iter()
        .map(|(path, size, mtime_ms)| SourceFile { path, size, mtime_ms, stamp: mtime_ms, session_titles: titles.clone(), ..Default::default() })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_rollout() {
        let lines = [
            json!({"ordinal":0,"timestamp":"2026-12-31T00:00:00Z","type":"session_meta","payload":{"id":"r1","session_id":"s1","cwd":"C:\\a b"}}),
            json!({"ordinal":1,"timestamp":"2026-12-31T00:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"<environment_context>x"}]}}),
            json!({"ordinal":2,"timestamp":"2026-12-31T00:00:02Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"/plan 做事"}]}}),
            json!({"ordinal":3,"timestamp":"2026-12-31T00:00:03Z","type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","call_id":"c1","input":"*** Begin Patch\n*** Update File: x.rs\n"}}),
            json!({"ordinal":4,"timestamp":"2026-12-31T00:00:04Z","type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"c1","output":[{"type":"input_text","text":"done"}]}}),
            json!({"ordinal":5,"timestamp":"2026-12-31T00:00:05Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":30},"last_token_usage":{"input_tokens":20,"cached_input_tokens":5,"output_tokens":10}}}}),
            json!({"ordinal":6,"timestamp":"2026-12-31T00:00:06Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":30},"last_token_usage":{"input_tokens":20}}}}),
        ];
        let text = lines.map(|l| l.to_string()).join("\n") + "\n";
        let parsed = parse_file(text.as_bytes(), &SourceFile::default());
        assert_eq!(parsed.group_key.as_deref(), Some("C--a-b"));
        let prompts: Vec<_> = parsed.events.iter().filter_map(|e| if let Event::Prompt(p) = e { Some(p) } else { None }).collect();
        assert_eq!((prompts.len(), prompts[0].command.as_deref()), (1, Some("plan")));
        let replies: Vec<_> = parsed.events.iter().filter_map(|e| if let Event::Assistant(a) = e { Some(a) } else { None }).collect();
        assert_eq!(replies.len(), 1);
        assert_eq!((replies[0].usage.unwrap().input, replies[0].tool_calls[0].file_path.as_deref(), replies[0].thinking.clone()), (15, Some("x.rs"), None));
        assert!(parsed.events.iter().any(|e| matches!(e, Event::ToolResult { tool_use_id, content, .. } if tool_use_id == "r1:c1" && content == "done")));
    }
}
