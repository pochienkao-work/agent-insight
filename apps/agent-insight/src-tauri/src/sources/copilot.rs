//! GitHub Copilot Chat（VS Code）：<workspaceStorage>/<hash>/chatSessions/*.jsonl。
//! **未驗證**：本機樣本的 requests 皆為空陣列，回應、工具與用量欄位依 VS Code 結構推測。
//! 不擷取工具執行結果與 thinking。
use super::common::{n, s, walk_files};
use super::{Adapter, Assistant, Event, Parsed, Prompt, ReadMode, SourceFile, ToolCall, Usage};
use serde_json::Value;
use std::path::Path;

pub static ADAPTER: Adapter = Adapter { id: "copilot", mode: ReadMode::Whole, discover, parse_line: None, parse_file: Some(parse_file) };

fn at<'a>(root: &'a mut Value, path: &[Value]) -> Option<&'a mut Value> {
    path.iter().try_fold(root, |cur, key| match key {
        Value::String(k) => cur.get_mut(k.as_str()),
        k => cur.get_mut(k.as_u64()? as usize),
    })
}

/// 依序套用快照與後續更新，還原最終狀態
fn replay(content: &[u8], events: &mut Vec<Event>) -> Option<Value> {
    let mut state: Option<Value> = None;
    for line in String::from_utf8_lossy(content).lines().map(str::trim).filter(|l| !l.is_empty()) {
        let Ok(o) = serde_json::from_str::<Value>(line) else {
            events.push(Event::Invalid);
            continue;
        };
        if o["kind"] == 0 && o["v"].is_object() {
            state = Some(o["v"].clone());
            continue;
        }
        let (Some(state), Some(path)) = (state.as_mut(), o["k"].as_array()) else { continue };
        if o["kind"] == 1 {
            let Some((last, parents)) = path.split_last() else { continue };
            match (at(state, parents), last) {
                (Some(Value::Object(m)), Value::String(k)) => {
                    m.insert(k.clone(), o["v"].clone());
                }
                (Some(Value::Array(a)), k) => {
                    if let Some(slot) = k.as_u64().and_then(|i| a.get_mut(i as usize)) {
                        *slot = o["v"].clone();
                    }
                }
                _ => {}
            }
        } else if o["kind"] == 2 {
            if let (Some(Value::Array(a)), Some(items)) = (at(state, path), o["v"].as_array()) {
                match o["i"].as_u64().map(|i| i as usize).filter(|i| *i <= a.len()) {
                    Some(i) => {
                        a.splice(i..i, items.iter().cloned());
                    }
                    None => a.extend(items.iter().cloned()),
                }
            }
        }
    }
    state
}

fn parse_file(content: &[u8], file: &SourceFile) -> Parsed {
    let mut events = Vec::new();
    let Some(state) = replay(content, &mut events) else { return Parsed { events, group_key: None, incomplete: false } };
    let session = s(&state["sessionId"]).map(str::to_string).unwrap_or_else(|| file.path.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
    for (i, r) in state["requests"].as_array().into_iter().flatten().enumerate() {
        let request = s(&r["requestId"]).map(str::to_string).unwrap_or_else(|| format!("{session}:{i}"));
        let Some(ts) = r["timestamp"].as_i64().or_else(|| state["creationDate"].as_i64()).and_then(chrono::DateTime::from_timestamp_millis) else {
            events.push(Event::Ignored);
            continue;
        };
        let ts = crate::db::iso(ts);
        if let Some(text) = s(&r["message"]["text"]) {
            events.push(Event::Prompt(Prompt { session_id: session.clone(), line_uuid: format!("{request}:q"), ts: ts.clone(), cwd: file.cwd.clone(), text: text.into(), ..Default::default() }));
        }
        let mut text = String::new();
        let mut tools: Vec<ToolCall> = Vec::new();
        for x in r["response"].as_array().into_iter().flatten() {
            if let Some(v) = x["value"].as_str().or_else(|| x["content"]["value"].as_str()) {
                text.push_str(v);
            }
            if x["kind"] == "toolInvocationSerialized" {
                if let Some(name) = s(&x["toolId"]) {
                    let id = s(&x["toolCallId"]).map(str::to_string).unwrap_or_else(|| tools.len().to_string());
                    tools.push(ToolCall { tool_use_id: format!("{request}:{id}"), name: name.into(), ..Default::default() });
                }
            }
        }
        let u = if r["result"]["usage"].is_object() { &r["result"]["usage"] } else { &r["result"]["metadata"]["usage"] };
        let usage = (n(&u["promptTokens"]) + n(&u["completionTokens"]) > 0)
            .then(|| Usage { input: n(&u["promptTokens"]), output: n(&u["completionTokens"]), cache_creation: 0, cache_read: 0 });
        let model = s(&r["modelId"]).map(str::to_string);
        if !text.is_empty() || usage.is_some() || model.is_some() {
            let id = format!("{request}:a");
            events.push(Event::Assistant(Box::new(Assistant {
                session_id: session.clone(),
                line_uuid: id.clone(),
                message_id: id,
                ts,
                cwd: file.cwd.clone(),
                model,
                usage,
                text,
                tool_calls: tools,
                ..Default::default()
            })));
        }
    }
    Parsed { events, group_key: None, incomplete: false }
}

fn workspace_folder(dir: &Path) -> Option<String> {
    let j: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("workspace.json")).ok()?).ok()?;
    let folder = s(&j["folder"])?;
    if !folder.starts_with("file:") {
        return Some(folder.into());
    }
    Some(reqwest::Url::parse(folder).ok()?.to_file_path().ok()?.to_string_lossy().into_owned())
}

fn discover(root: &Path) -> Vec<SourceFile> {
    walk_files(root, &|n| n.ends_with(".jsonl"))
        .into_iter()
        .filter_map(|(path, size, mtime_ms)| {
            let hash = path.parent().filter(|p| p.file_name().is_some_and(|n| n == "chatSessions"))?.parent()?;
            let cwd = workspace_folder(hash);
            let group_key = hash.file_name()?.to_string_lossy().into_owned();
            Some(SourceFile { path, group_key, cwd, size, mtime_ms, stamp: mtime_ms, ..Default::default() })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replays_updates() {
        let text = concat!(
            r#"{"kind":0,"v":{"sessionId":"c1","requests":[]}}"#, "\n",
            r#"{"kind":2,"k":["requests"],"v":[{"requestId":"q1","timestamp":1767139200000,"message":{"text":"問"},"response":[]}]}"#, "\n",
            r#"{"kind":2,"k":["requests",0,"response"],"v":[{"value":"答"}]}"#, "\n",
            r#"{"kind":1,"k":["requests",0,"modelId"],"v":"m"}"#, "\n"
        );
        let p = parse_file(text.as_bytes(), &SourceFile::default());
        assert!(matches!(&p.events[1], Event::Assistant(a) if a.text == "答" && a.model.as_deref() == Some("m") && a.usage.is_none()));
    }
}
