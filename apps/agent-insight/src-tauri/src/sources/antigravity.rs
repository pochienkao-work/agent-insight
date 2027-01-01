//! Antigravity（含 IDE、CLI）：~/.gemini/<應用>/brain/<UUID>/.system_generated/logs/transcript_full.jsonl。
//! model 與 token 來自 conversations/<UUID>.db（語意未經官方驗證）；標題與子 Agent 關聯來自 conversation_summaries.db。
//! 工具結果沒有呼叫 ID：以緊接在回應之後的 MODEL 步驟「依順序配對」（推斷）。
use super::antigravity_db::{read_generations, read_summaries, Generation, Summary};
use super::common::{action_kind, s, skill_name_in_text, stat};
use super::{Adapter, Assistant, Event, Parsed, Prompt, ReadMode, SourceFile, ToolCall, Usage};
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};

pub static ADAPTER: Adapter = Adapter { id: "antigravity", mode: ReadMode::Whole, discover, parse_line: None, parse_file: Some(parse_file) };

const FILE_TOOLS: &[&str] = &["write_to_file", "replace_file_content", "multi_replace_file_content", "write_file", "edit_file"];

/// 只有讀取 SKILL.md 才算使用；寫入是在編輯 SKILL
fn skill_of(name: &str, args: &Value) -> Option<String> {
    let target = match name {
        "view_file" => &args["AbsolutePath"],
        "run_command" => &args["CommandLine"],
        _ => return None,
    };
    target.as_str().and_then(skill_name_in_text)
}

fn between<'a>(text: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let rest = &text[text.find(open)? + open.len()..];
    Some(rest[..rest.find(close)?].trim())
}

/// 一次生成含多個回應時，用量只掛在第一個
fn by_step(generations: &[Generation], planners: &HashSet<i64>) -> HashMap<i64, (Option<String>, Option<Usage>)> {
    let mut out: HashMap<i64, (Option<String>, Option<Usage>)> = HashMap::new();
    for g in generations {
        let mut steps: Vec<i64> = g.steps.iter().copied().filter(|i| planners.contains(i)).collect();
        steps.sort();
        for (n, index) in steps.into_iter().enumerate() {
            let cur = out.entry(index).or_default();
            if cur.0.is_none() {
                cur.0.clone_from(&g.model);
            }
            if let (0, Some(u)) = (n, g.usage) {
                let mut total = cur.1.unwrap_or_default();
                total.input += u.input;
                total.output += u.output;
                total.cache_read += u.cache_read;
                cur.1 = Some(total);
            }
        }
    }
    out
}

fn session_id_of(path: &Path) -> String {
    path.ancestors().nth(3).and_then(Path::file_name).map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn parse_file(content: &[u8], file: &SourceFile) -> Parsed {
    let session = session_id_of(&file.path);
    let child = file.subagent_of.is_some();
    let mut events = Vec::new();
    let mut lines = Vec::new();
    for line in String::from_utf8_lossy(content).lines().map(str::trim).filter(|l| !l.is_empty()) {
        match serde_json::from_str::<Value>(line).ok().filter(Value::is_object) {
            Some(o) => lines.push(o),
            None => events.push(Event::Invalid),
        }
    }
    let planners: HashSet<i64> = lines.iter().filter(|o| o["type"] == "PLANNER_RESPONSE").filter_map(|o| o["step_index"].as_i64()).collect();
    let generations = file.companion_db.as_deref().map(read_generations);
    let by_step = by_step(generations.as_ref().and_then(|g| g.as_ref().ok()).map_or(&[][..], Vec::as_slice), &planners);
    let mut pending: VecDeque<String> = VecDeque::new();

    for o in &lines {
        let (Some(ts), Some(index)) = (s(&o["created_at"]), o["step_index"].as_i64()) else {
            events.push(Event::Ignored);
            continue;
        };
        let step = format!("step-{index}");
        let text = o["content"].as_str().unwrap_or("");
        match o["type"].as_str() {
            Some("PLANNER_RESPONSE") => {
                pending.clear();
                let mut tools: Vec<ToolCall> = Vec::new();
                for c in o["tool_calls"].as_array().into_iter().flatten() {
                    let Some(name) = s(&c["name"]) else { continue };
                    let args = &c["args"];
                    let id = format!("{session}:{step}:{}", tools.len());
                    pending.push_back(id.clone());
                    tools.push(ToolCall {
                        tool_use_id: id,
                        name: name.into(),
                        file_path: FILE_TOOLS.contains(&name).then(|| s(&args["TargetFile"]).or_else(|| s(&args["Path"]))).flatten().map(Into::into),
                        skill_name: skill_of(name, args),
                        action_kind: action_kind(name, args),
                        input: (!args.is_null()).then(|| args.clone()),
                    });
                }
                let extra = by_step.get(&index);
                events.push(Event::Assistant(Box::new(Assistant {
                    session_id: session.clone(),
                    line_uuid: step.clone(),
                    message_id: step,
                    ts: ts.into(),
                    cwd: file.cwd.clone(),
                    sidechain: child,
                    model: extra.and_then(|e| e.0.clone()),
                    usage: extra.and_then(|e| e.1),
                    text: text.into(),
                    tool_calls: tools,
                    thinking: s(&o["thinking"]).map(Into::into),
                    ..Default::default()
                })));
            }
            Some("USER_INPUT") => {
                pending.clear();
                let text = between(text, "<USER_REQUEST>", "</USER_REQUEST>").unwrap_or(text);
                let command = text.strip_prefix('/').and_then(|r| r.split(|c: char| c.is_whitespace() || c == '/').next()).filter(|c| !c.is_empty());
                events.push(Event::Prompt(Prompt {
                    session_id: session.clone(),
                    line_uuid: step,
                    ts: ts.into(),
                    cwd: file.cwd.clone(),
                    command: command.filter(|_| !child).map(Into::into),
                    sidechain: child,
                    keep_sidechain: child,
                    text: text.into(),
                }));
            }
            // 子對話的派工內容：供時間軸顯示，不算提問
            Some("SYSTEM_MESSAGE") if child && index == 0 && !text.is_empty() => {
                let text = text.trim().trim_start_matches("<SYSTEM_MESSAGE>").trim_end_matches("</SYSTEM_MESSAGE>").trim();
                events.push(Event::Prompt(Prompt { session_id: session.clone(), line_uuid: step, ts: ts.into(), cwd: file.cwd.clone(), sidechain: true, keep_sidechain: true, text: text.into(), command: None }));
            }
            _ => match if o["source"] == "MODEL" { pending.pop_front() } else { None } {
                Some(tool_use_id) => {
                    let error = s(&o["error"]);
                    events.push(Event::ToolResult { tool_use_id, content: error.unwrap_or(text).into(), is_error: error.is_some() });
                }
                None => events.push(Event::Ignored),
            },
        }
    }
    // 放在最後：session 寫入之後才能更新標題與關聯
    if let Some(title) = &file.title {
        events.push(Event::SessionTitle { session_id: session.clone(), title: title.clone() });
    }
    if let Some((parent, name)) = &file.subagent_of {
        events.push(Event::Subagent { session_id: session, parent_session_id: parent.clone(), agent_name: name.clone() });
    }
    Parsed { events, group_key: None, incomplete: matches!(generations, Some(Err(true))) }
}

/// 由 USER_INPUT 的 Active Document 往上找 .git 目錄推斷專案
fn infer_cwd(path: &Path) -> Option<PathBuf> {
    let mut head = Vec::new();
    std::fs::File::open(path).ok()?.take(256 * 1024).read_to_end(&mut head).ok()?;
    let head = String::from_utf8_lossy(&head);
    let rest = &head[head.find("Active Document: ")? + "Active Document: ".len()..];
    let raw = &rest[..rest.find(" (")?];
    if raw.contains('"') {
        return None;
    }
    let doc: String = serde_json::from_str(&format!("\"{raw}\"")).ok()?;
    Path::new(&doc).ancestors().skip(1).take(20).find(|d| d.join(".git").is_dir()).map(Path::to_path_buf)
}

fn sub_dirs(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    v.sort();
    v
}

/// 標題新增或改變時重讀該檔
fn text_stamp(text: Option<&str>) -> i64 {
    text.map_or(0, |t| t.encode_utf16().fold(0i64, |h, c| (h * 31 + c as i64) % 1_000_003) + 1)
}

fn discover(root: &Path) -> Vec<SourceFile> {
    let apps: Vec<PathBuf> = if root.join("brain").is_dir() { vec![root.to_path_buf()] } else { sub_dirs(root).into_iter().filter(|d| d.join("brain").is_dir()).collect() };
    let mut summaries: HashMap<String, Summary> = HashMap::new();
    for app in &apps {
        for (id, s) in read_summaries(&app.join("conversation_summaries.db")) {
            summaries.entry(id).or_default().merge(s);
        }
    }
    let mut out = Vec::new();
    for app in &apps {
        for dir in sub_dirs(&app.join("brain")) {
            let Some(id) = dir.file_name().map(|n| n.to_string_lossy().into_owned()) else { continue };
            let logs = dir.join(".system_generated").join("logs");
            let Some((path, (size, mtime_ms))) = ["transcript_full.jsonl", "transcript.jsonl"]
                .iter()
                .find_map(|n| stat(&logs.join(n)).map(|i| (logs.join(n), i)))
            else {
                continue;
            };
            let db = app.join("conversations").join(format!("{id}.db"));
            let db_info = stat(&db);
            // 開啟對話時會產生空的 -wal，有內容才算變動
            let wal = db_info.and_then(|_| stat(&db.with_extension("db-wal"))).filter(|w| w.0 > 0);
            let summary = summaries.get(&id);
            let subagent_of = summary.and_then(|s| s.parent.clone().map(|p| (p, s.agent_name.clone())));
            let title = summary.and_then(Summary::display_title);
            let cwd = infer_cwd(&path);
            out.push(SourceFile {
                group_key: cwd.as_deref().and_then(Path::file_name).map_or("antigravity".into(), |n| n.to_string_lossy().into_owned()),
                cwd: cwd.map(|c| c.to_string_lossy().into_owned()),
                stamp: mtime_ms + db_info.map_or(0, |d| d.1) + wal.map_or(0, |w| w.1) + subagent_of.is_some() as i64 + text_stamp(title.as_deref()),
                companion_db: db_info.map(|_| db),
                title,
                subagent_of,
                path,
                size,
                mtime_ms,
                ..Default::default()
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pairs_results_in_order_and_links_subagent() {
        let lines = [
            json!({"step_index":0,"created_at":"2026-12-31T00:00:00Z","source":"USER_EXPLICIT","type":"USER_INPUT","content":"<USER_REQUEST>\n/plan 做\n</USER_REQUEST><ADDITIONAL_METADATA></ADDITIONAL_METADATA>"}),
            json!({"step_index":1,"created_at":"2026-12-31T00:00:01Z","source":"MODEL","type":"PLANNER_RESPONSE","thinking":"想","tool_calls":[{"name":"view_file","args":{"AbsolutePath":"C:\\s\\my-skill\\SKILL.md"}},{"name":"write_to_file","args":{"TargetFile":"a.rs"}}]}),
            json!({"step_index":2,"created_at":"2026-12-31T00:00:02Z","source":"MODEL","type":"VIEW_FILE","content":"R1"}),
            json!({"step_index":3,"created_at":"2026-12-31T00:00:03Z","source":"SYSTEM","type":"CHECKPOINT","content":"x"}),
            json!({"step_index":4,"created_at":"2026-12-31T00:00:04Z","source":"MODEL","type":"CODE_ACTION","content":"R2"}),
        ];
        let text = lines.map(|l| l.to_string()).join("\n");
        let file = SourceFile { path: PathBuf::from("app/brain/conv-1/.system_generated/logs/transcript_full.jsonl"), ..Default::default() };
        let p = parse_file(text.as_bytes(), &file);
        let results: Vec<_> = p.events.iter().filter_map(|e| if let Event::ToolResult { tool_use_id, content, .. } = e { Some((tool_use_id.as_str(), content.as_str())) } else { None }).collect();
        assert_eq!(results, vec![("conv-1:step-1:0", "R1"), ("conv-1:step-1:1", "R2")]);
        assert!(matches!(&p.events[0], Event::Prompt(x) if x.command.as_deref() == Some("plan")));
        assert!(matches!(&p.events[1], Event::Assistant(a) if a.tool_calls[0].skill_name.as_deref() == Some("my-skill") && a.thinking.as_deref() == Some("想")));
    }
}
