//! Claude Code transcript（~/.claude/projects 底下的 *.jsonl）。
use super::common::{action_kind, n, s, walk_files};
use super::{Adapter, Assistant, Event, Prompt, ReadMode, SourceFile, ToolCall, Usage};
use serde_json::Value;
use std::path::Path;

pub static ADAPTER: Adapter = Adapter { id: super::CLAUDE, mode: ReadMode::Lines, discover, parse_line: Some(parse_line), parse_file: None };

const FILE_CHANGE_TOOLS: &[&str] = &["Edit", "Write", "MultiEdit", "NotebookEdit"];

fn discover(root: &Path) -> Vec<SourceFile> {
    walk_files(root, &|name| name.ends_with(".jsonl"))
        .into_iter()
        .filter_map(|(path, size, mtime_ms)| {
            let rel: Vec<String> = path.strip_prefix(root).ok()?.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
            // 直接放在根目錄的檔案沒有專案資料夾
            (rel.len() >= 2).then(|| SourceFile {
                group_key: rel[0].clone(),
                subagent: rel.iter().any(|p| p == "subagents"),
                path,
                size,
                mtime_ms,
                stamp: mtime_ms,
                ..Default::default()
            })
        })
        .collect()
}

fn command_name(text: &str) -> Option<String> {
    let rest = &text[text.find("<command-name>")? + "<command-name>".len()..];
    let name = rest[..rest.find("</command-name>")?].trim().trim_start_matches('/');
    (!name.is_empty() && !name.contains(char::is_whitespace) && !name.contains('<')).then(|| name.to_string())
}

/// 工具結果的內容：字串，或含 text 區塊的陣列（圖片等其他區塊不保存）
fn result_text(content: &Value) -> String {
    match content {
        Value::String(t) => t.clone(),
        Value::Array(a) => a.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

pub fn parse_line(line: &str) -> Vec<Event> {
    let t = line.trim();
    if t.is_empty() {
        return vec![Event::Ignored];
    }
    let Ok(o) = serde_json::from_str::<Value>(t) else { return vec![Event::Invalid] };
    if !o.is_object() {
        return vec![Event::Invalid];
    }
    match o["type"].as_str() {
        Some("assistant") => vec![parse_assistant(&o)],
        Some("user") => parse_user(&o),
        Some(kind @ ("ai-title" | "custom-title")) => {
            let custom = kind == "custom-title";
            match (s(&o["sessionId"]), s(&o[if custom { "customTitle" } else { "aiTitle" }])) {
                (Some(sid), Some(title)) => vec![Event::Title { session_id: sid.into(), title: title.into(), custom }],
                _ => vec![Event::Ignored],
            }
        }
        _ => vec![Event::Ignored],
    }
}

fn parse_assistant(o: &Value) -> Event {
    let m = &o["message"];
    let (Some(sid), Some(uuid), Some(ts), Some(mid)) = (s(&o["sessionId"]), s(&o["uuid"]), s(&o["timestamp"]), s(&m["id"])) else {
        return Event::Ignored;
    };
    if m["role"] != "assistant" {
        return Event::Ignored;
    }
    let mut texts = Vec::new();
    let mut thoughts = Vec::new();
    let mut tool_calls = Vec::new();
    for b in m["content"].as_array().into_iter().flatten() {
        match b["type"].as_str() {
            Some("text") => texts.extend(s(&b["text"])),
            Some("thinking") => thoughts.extend(s(&b["thinking"])),
            Some("tool_use") => {
                let (Some(id), Some(name)) = (b["id"].as_str(), b["name"].as_str()) else { continue };
                let input = &b["input"];
                tool_calls.push(ToolCall {
                    tool_use_id: id.into(),
                    name: name.into(),
                    file_path: FILE_CHANGE_TOOLS.contains(&name).then(|| s(&input["file_path"]).or_else(|| s(&input["notebook_path"]))).flatten().map(Into::into),
                    skill_name: (name == "Skill").then(|| s(&input["skill"])).flatten().map(Into::into),
                    action_kind: action_kind(name, input),
                    input: (!input.is_null()).then(|| input.clone()),
                });
            }
            _ => {}
        }
    }
    let u = &m["usage"];
    Event::Assistant(Box::new(Assistant {
        session_id: sid.into(),
        line_uuid: uuid.into(),
        message_id: mid.into(),
        ts: ts.into(),
        cwd: s(&o["cwd"]).map(Into::into),
        model: s(&m["model"]).map(Into::into),
        request_id: s(&o["requestId"]).map(Into::into),
        skill: s(&o["attributionSkill"]).map(Into::into),
        sidechain: o["isSidechain"] == true,
        usage: u.is_object().then(|| Usage {
            input: n(&u["input_tokens"]),
            output: n(&u["output_tokens"]),
            cache_creation: n(&u["cache_creation_input_tokens"]),
            cache_read: n(&u["cache_read_input_tokens"]),
        }),
        text: texts.join("\n"),
        tool_calls,
        thinking: (!thoughts.is_empty()).then(|| thoughts.join("\n")),
    }))
}

fn parse_user(o: &Value) -> Vec<Event> {
    let m = &o["message"];
    if m["role"] != "user" || o["isMeta"] == true {
        return vec![Event::Ignored];
    }
    let text = match &m["content"] {
        Value::String(t) => t.clone(),
        Value::Array(a) => {
            // 含 tool_result 的是工具回傳，不是使用者提問
            if a.iter().any(|b| b["type"] == "tool_result") {
                return a
                    .iter()
                    .filter(|b| b["type"] == "tool_result")
                    .filter_map(|b| {
                        Some(Event::ToolResult { tool_use_id: s(&b["tool_use_id"])?.into(), content: result_text(&b["content"]), is_error: b["is_error"] == true })
                    })
                    .collect();
            }
            a.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n")
        }
        _ => return vec![Event::Ignored],
    };
    let (Some(sid), Some(uuid), Some(ts)) = (s(&o["sessionId"]), s(&o["uuid"]), s(&o["timestamp"])) else { return vec![Event::Ignored] };
    let text = text.trim();
    // 由系統產生的內容，不是使用者輸入
    if text.is_empty() || text.starts_with("<local-command-") || text.starts_with("<system-reminder>") {
        return vec![Event::Ignored];
    }
    vec![Event::Prompt(Prompt {
        session_id: sid.into(),
        line_uuid: uuid.into(),
        ts: ts.into(),
        cwd: s(&o["cwd"]).map(Into::into),
        sidechain: o["isSidechain"] == true,
        command: command_name(text),
        text: text.into(),
        keep_sidechain: false,
    })]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn one(v: Value) -> Event {
        parse_line(&v.to_string()).remove(0)
    }

    #[test]
    fn parses_assistant_blocks() {
        let e = one(json!({"type":"assistant","sessionId":"s","uuid":"u","timestamp":"2026-12-31T00:00:00Z","cwd":"C:/p",
            "message":{"id":"m","role":"assistant","model":"x","usage":{"input_tokens":3,"output_tokens":4},
            "content":[{"type":"thinking","thinking":""},{"type":"text","text":"hi"},
              {"type":"tool_use","id":"t1","name":"Write","input":{"file_path":"a.txt","content":"zz"}},
              {"type":"tool_use","id":"t2","name":"Skill","input":{"skill":"dev-pilot"}}]}}));
        let Event::Assistant(a) = e else { panic!() };
        assert_eq!((a.text.as_str(), a.thinking.clone()), ("hi", None));
        assert_eq!(a.tool_calls[0].file_path.as_deref(), Some("a.txt"));
        assert_eq!(a.tool_calls[1].skill_name.as_deref(), Some("dev-pilot"));
        assert_eq!(a.usage.unwrap().output, 4);
    }

    #[test]
    fn user_lines() {
        let base = |c: Value| json!({"type":"user","sessionId":"s","uuid":"u","timestamp":"2026-12-31T00:00:00Z","message":{"role":"user","content":c}});
        let Event::Prompt(p) = one(base(json!("<command-name>/plan</command-name> x"))) else { panic!() };
        assert_eq!(p.command.as_deref(), Some("plan"));
        assert!(matches!(one(base(json!("<system-reminder>x"))), Event::Ignored));
        let Event::ToolResult { content, is_error, .. } = one(base(json!([{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":[{"type":"text","text":"boom"}]}]))) else { panic!() };
        assert_eq!((content.as_str(), is_error), ("boom", true));
        assert!(matches!(parse_line("{broken").remove(0), Event::Invalid));
    }
}
