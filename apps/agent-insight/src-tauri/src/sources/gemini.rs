//! Gemini CLI：~/.gemini/tmp/<專案>/chats/session-*.jsonl。
//! 已驗證：只有 user 訊息的樣本。**未驗證**（本機無樣本）：gemini 回應的 model／tokens／toolCalls／thoughts／result。
use super::common::{action_kind, n, s, skill_name_in_text, walk_files};
use super::{Adapter, Assistant, Event, Parsed, Prompt, ReadMode, SourceFile, ToolCall, Usage};
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

pub static ADAPTER: Adapter = Adapter { id: "gemini", mode: ReadMode::Whole, discover, parse_line: None, parse_file: Some(parse_file) };

fn content_text(c: &Value) -> String {
    match c {
        Value::String(t) => t.clone(),
        Value::Array(a) => a.iter().filter_map(|x| x.as_str().or_else(|| x["text"].as_str())).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n"),
        other => other["text"].as_str().unwrap_or("").to_string(),
    }
}

fn usage(t: &Value) -> Option<Usage> {
    let input = n(&t["input"]);
    let cached = n(&t["cached"]).min(input);
    let output = n(&t["output"]) + n(&t["thoughts"]);
    (input + output + cached > 0).then(|| Usage { input: input - cached, output, cache_creation: 0, cache_read: cached })
}

fn parse_file(content: &[u8], file: &SourceFile) -> Parsed {
    let mut events = Vec::new();
    let mut session: Option<String> = None;
    let mut by_id: HashMap<String, Value> = HashMap::new();
    let mut order = Vec::new();
    let mut upsert = |m: Value| {
        if let Some(id) = s(&m["id"]).map(str::to_string) {
            if !by_id.contains_key(&id) {
                order.push(id.clone());
            }
            by_id.insert(id, m);
        }
    };
    for line in String::from_utf8_lossy(content).lines().map(str::trim).filter(|l| !l.is_empty()) {
        let Some(o) = serde_json::from_str::<Value>(line).ok().filter(Value::is_object) else {
            events.push(Event::Invalid);
            continue;
        };
        if o["$set"].is_object() {
            for m in o["$set"]["messages"].as_array().into_iter().flatten() {
                upsert(m.clone());
            }
        } else if s(&o["sessionId"]).is_some() && o["type"].is_null() {
            session = s(&o["sessionId"]).map(Into::into);
        } else if s(&o["id"]).is_some() && s(&o["type"]).is_some() && s(&o["timestamp"]).is_some() {
            upsert(o);
        } else {
            events.push(Event::Ignored);
        }
    }
    let session = session.unwrap_or_else(|| file.path.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
    for id in order {
        let m = &by_id[&id];
        let Some(ts) = s(&m["timestamp"]) else {
            events.push(Event::Ignored);
            continue;
        };
        match m["type"].as_str() {
            Some("user") => events.push(Event::Prompt(Prompt {
                session_id: session.clone(),
                line_uuid: id.clone(),
                ts: ts.into(),
                cwd: file.cwd.clone(),
                text: content_text(&m["content"]),
                ..Default::default()
            })),
            Some("gemini" | "model" | "assistant") => {
                let mut tools: Vec<ToolCall> = Vec::new();
                let mut results = Vec::new();
                for c in m["toolCalls"].as_array().into_iter().flatten() {
                    let Some(name) = s(&c["name"]) else { continue };
                    let tool_use_id = format!("{session}:{}", s(&c["id"]).map(str::to_string).unwrap_or_else(|| format!("{id}:{}", tools.len())));
                    let args = &c["args"];
                    if !c["result"].is_null() {
                        results.push(Event::ToolResult { tool_use_id: tool_use_id.clone(), content: c["result"].as_str().map(Into::into).unwrap_or_else(|| c["result"].to_string()), is_error: false });
                    }
                    tools.push(ToolCall {
                        tool_use_id,
                        name: name.into(),
                        skill_name: if name == "activate_skill" { s(&args["name"]).map(Into::into) } else { skill_name_in_text(&args.to_string()) },
                        action_kind: action_kind(name, args),
                        input: (!args.is_null()).then(|| args.clone()),
                        file_path: None,
                    });
                }
                let thoughts: Vec<String> = m["thoughts"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|t| s(&t["description"]).or_else(|| t.as_str()).map(str::to_string))
                    .collect();
                events.push(Event::Assistant(Box::new(Assistant {
                    session_id: session.clone(),
                    line_uuid: id.clone(),
                    message_id: id.clone(),
                    ts: ts.into(),
                    cwd: file.cwd.clone(),
                    model: s(&m["model"]).map(Into::into),
                    usage: usage(&m["tokens"]),
                    text: content_text(&m["content"]),
                    tool_calls: tools,
                    thinking: (!thoughts.is_empty()).then(|| thoughts.join("\n")),
                    ..Default::default()
                })));
                events.extend(results);
            }
            _ => events.push(Event::Ignored),
        }
    }
    Parsed { events, group_key: None, incomplete: false }
}

fn discover(root: &Path) -> Vec<SourceFile> {
    walk_files(root, &|n| n.starts_with("session-") && n.ends_with(".jsonl"))
        .into_iter()
        .filter_map(|(path, size, mtime_ms)| {
            let chats = path.parent().filter(|p| p.file_name().is_some_and(|n| n == "chats"))?;
            let project = chats.parent()?;
            let cwd = std::fs::read_to_string(project.join(".project_root")).ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
            let group_key = project.file_name()?.to_string_lossy().into_owned();
            Some(SourceFile { path, group_key, cwd, size, mtime_ms, stamp: mtime_ms, ..Default::default() })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn set_replaces_and_unverified_fields_are_optional() {
        let text = concat!(
            r#"{"sessionId":"g1","kind":"main"}"#, "\n",
            r#"{"$set":{"messages":[{"id":"a","timestamp":"2026-12-31T00:00:00Z","type":"user","content":"舊"}]}}"#, "\n",
            r#"{"$set":{"messages":[{"id":"a","timestamp":"2026-12-31T00:00:00Z","type":"user","content":[{"text":"新"}]},{"id":"b","timestamp":"2026-12-31T00:00:01Z","type":"gemini","content":"好"}]}}"#, "\n"
        );
        let p = parse_file(text.as_bytes(), &SourceFile::default());
        assert_eq!(p.events.len(), 2);
        assert!(matches!(&p.events[0], Event::Prompt(x) if x.text == "新"));
        assert!(matches!(&p.events[1], Event::Assistant(a) if a.usage.is_none() && a.thinking.is_none()));
    }
}
