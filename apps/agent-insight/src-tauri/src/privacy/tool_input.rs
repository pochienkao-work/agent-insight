//! 工具呼叫的指令與參數：移除內容 → 遮罩 → 限長 2,000 字元（規則沿用 AgentMonitor privacy/tool-input.ts）。
//! 寫入類工具只留路徑、瀏覽器類工具完全不存。已知限制：以 echo、python -c 等方式內嵌的檔案內容無法辨識。
use super::mask::{mask_text, re, replace};
use crate::sources::common::{patch_file_paths, COMMAND_TOOLS};
use fancy_regex::{Captures, Regex};
use serde_json::{Map, Value};
use std::sync::LazyLock;

pub const TOOL_INPUT_LIMIT: usize = 2000;
const REMOVED: &str = "[內容已移除]";

static WRITE_TOOL: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)write|edit|replace|patch|create_?file|insert_|append"));
static BROWSER_TOOL: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)browser|playwright|puppeteer|chrome|computer|webpage|screenshot|navigate"));
static CONTENT_KEY: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)^(file_?)?contents?$|^code(_?content)?$|^(new|old)_?(str|string|source|text)$|^file_text$|patch|^diff$|^replacement|^target_?content$|base64|^edits$")
});
static NOISE_KEY: LazyLock<Regex> = LazyLock::new(|| re(r"^tool(Action|Summary)$"));
static PATH_KEY: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^(file_?path|notebook_?path|path|target_?file|absolute_?path)$"));
static SECRET_KEY: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)passw|passphrase|pwd$|secret|api[_-]?key|access[_-]?key|token$|authorization|cookie|credential|密碼|金鑰")
});

/// (樣式, 遮罩類型)；第 1 組保留，其餘取代
static CLI_SECRETS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    vec![
        (re(r#"(?i)(--?(?:password|passwd|pwd|token|secret|api[-_]?key|access[-_]?key|client[-_]?secret)(?:\s+|=))("[^"\n]*"|'[^'\n]*'|[^\s;|&"']+)"#), "金鑰"),
        (re(r#"(?i)((?<![A-Za-z0-9_])curl(?![A-Za-z0-9_])[^\n|;&]*?\s(?:-u|--user)(?:\s+|=)?["']?[^\s:"']+:)([^\s"']+)"#), "密碼"),
        (re(r#"(?i)((?<![A-Za-z0-9_])sshpass\s+-p\s*)("[^"\n]*"|'[^'\n]*'|\S+)"#), "密碼"),
        (re(r"(?i)((?<![A-Za-z0-9_])(?:mysql|mysqldump|mariadb)(?![A-Za-z0-9_])[^\n|;&]*?\s-p)([^\s-]\S*)"), "密碼"),
        (re(r"((?<![A-Za-z0-9_])Basic\s+)([A-Za-z0-9+/=]{12,})"), "金鑰"),
        (re(r#"(?i)(ConvertTo-SecureString\s+(?:-String\s+)?)("[^"\n]*"|'[^'\n]*')"#), "密碼"),
    ]
});
static HEREDOC: LazyLock<Regex> = LazyLock::new(|| {
    re(r#"(<<-?[ \t]*\\?(["']?)([A-Za-z_][A-Za-z0-9_]*)\2[^\n]*\n)[\s\S]*?(\n[ \t]*\3(?![A-Za-z0-9_])|$)"#)
});
static HERE_STRING: LazyLock<Regex> = LazyLock::new(|| re(r#"@(["'])[ \t]*\r?\n[\s\S]*?(\r?\n\1@|$)"#));

fn g(c: &Captures, i: usize) -> String {
    c.get(i).map(|m| m.as_str().to_string()).unwrap_or_default()
}

pub fn mask_command_text(text: &str) -> String {
    let mut s = text.to_string();
    for (r, kind) in CLI_SECRETS.iter() {
        s = replace(s, r, |c| format!("{}[已遮罩:{kind}]", g(c, 1)));
    }
    mask_text(&s)
}

fn strip_inline_content(text: &str) -> String {
    let s = replace(text.to_string(), &HEREDOC, |c| format!("{}{REMOVED}{}", g(c, 1), g(c, 4)));
    replace(s, &HERE_STRING, |c| format!("@{}\n{REMOVED}{}", g(c, 1), g(c, 2)))
}

fn patch_summary(text: &str) -> String {
    let paths = patch_file_paths(&text.replace("\\r\\n", "\n").replace("\\n", "\n"));
    if paths.is_empty() {
        REMOVED.into()
    } else {
        serde_json::json!({ "apply_patch": paths }).to_string()
    }
}

fn clean_string(s: &str) -> String {
    if s.contains("*** Begin Patch") {
        patch_summary(s)
    } else {
        strip_inline_content(s)
    }
}

fn hit(r: &Regex, s: &str) -> bool {
    r.is_match(s).unwrap_or(true)
}

/// 移除內容並逐值遮罩（序列化之前遮罩，避免跳脫字元讓樣式比對失敗）
fn clean(v: &Value, depth: usize) -> Value {
    match v {
        Value::String(s) => Value::String(mask_command_text(&clean_string(s))),
        _ if depth > 6 => REMOVED.into(),
        Value::Array(a) => Value::Array(a.iter().map(|x| clean(x, depth + 1)).collect()),
        Value::Object(o) => {
            let mut out = Map::new();
            for (k, x) in o {
                if hit(&NOISE_KEY, k) {
                    continue;
                }
                if hit(&CONTENT_KEY, k) {
                    out.insert(k.clone(), REMOVED.into());
                } else if hit(&SECRET_KEY, k) && !x.is_null() && x != "" {
                    out.insert(k.clone(), "[已遮罩:金鑰]".into());
                } else {
                    out.insert(mask_text(k), clean(x, depth + 1));
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// function_call 的參數常是 JSON 字串
fn parsed(args: &Value) -> Value {
    if let Value::String(s) = args {
        let t = s.trim();
        if t.starts_with('{') || t.starts_with('[') {
            if let Ok(v) = serde_json::from_str(t) {
                return v;
            }
        }
    }
    args.clone()
}

fn paths_only(args: &Value) -> Option<String> {
    match args {
        Value::String(s) => s.contains("*** Begin Patch").then(|| patch_summary(s)),
        Value::Object(o) => {
            let mut out = Map::new();
            for (k, v) in o {
                if hit(&PATH_KEY, k) && v.as_str().is_some_and(|s| !s.is_empty()) {
                    out.insert(k.clone(), v.clone());
                }
            }
            if !out.is_empty() {
                return Some(clean(&Value::Object(out), 0).to_string());
            }
            o.values().filter_map(Value::as_str).find(|s| s.contains("*** Begin Patch")).map(patch_summary)
        }
        _ => None,
    }
}

fn is_browser_call(name: &str, args: &Value) -> bool {
    hit(&BROWSER_TOOL, name)
        || ["ServerName", "ToolName", "server", "tool"].iter().any(|k| args.get(k).and_then(Value::as_str).is_some_and(|s| hit(&BROWSER_TOOL, s)))
}

fn render(name: &str, args: &Value) -> Option<String> {
    if hit(&WRITE_TOOL, name) {
        return paths_only(args);
    }
    if let Value::String(s) = args {
        return Some(mask_command_text(&clean_string(s)));
    }
    if !args.is_object() && !args.is_array() {
        return None;
    }
    if COMMAND_TOOLS.contains(&name) {
        let command = ["command", "cmd", "CommandLine"].iter().find_map(|k| args.get(k)).and_then(|c| match c {
            Value::String(s) => Some(s.clone()),
            Value::Array(a) => Some(a.iter().map(|x| x.as_str().map(str::to_string).unwrap_or_else(|| x.to_string())).collect::<Vec<_>>().join(" ")),
            _ => None,
        });
        if let Some(c) = command {
            return Some(mask_command_text(&clean_string(&c)));
        }
    }
    let value = clean(args, 0);
    if value.as_object().is_some_and(Map::is_empty) {
        return None;
    }
    Some(value.to_string())
}

fn limit(s: String) -> String {
    if s.chars().count() <= TOOL_INPUT_LIMIT {
        return s;
    }
    s.chars().take(TOOL_INPUT_LIMIT - 1).chain(['…']).collect()
}

/// 可寫入資料庫的指令／參數文字；沒有可保存的內容時回傳 None
pub fn tool_input_text(name: &str, args: &Value) -> Option<String> {
    let value = parsed(args);
    if value.is_null() || value == "" || is_browser_call(name, &value) {
        return None;
    }
    let text = render(name, &value)?.replace('\0', "");
    let text = text.trim();
    (!text.is_empty()).then(|| limit(mask_text(text)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn write_tools_keep_only_paths() {
        let out = tool_input_text("Write", &json!({"file_path": "C:/p/a.rs", "content": "fn secret() {}"})).unwrap();
        assert!(out.contains("a.rs") && !out.contains("secret()"), "{out}");
        let patch = "*** Begin Patch\n*** Update File: src/x.py\n-password = 'abc12345'\n*** End Patch";
        let out = tool_input_text("apply_patch", &json!(patch)).unwrap();
        assert_eq!(out, r#"{"apply_patch":["src/x.py"]}"#);
    }

    #[test]
    fn browser_tools_are_not_stored() {
        assert_eq!(tool_input_text("browser_type", &json!({"text": "x"})), None);
        assert_eq!(tool_input_text("call_mcp_tool", &json!({"ServerName": "playwright", "x": 1})), None);
    }

    #[test]
    fn commands_drop_heredoc_and_secrets() {
        let cmd = "cat > f <<'EOF'\n機密檔案內容\nEOF\ncurl -u admin:hunter2pw https://x && mysql -pTopSecret1 && tool --token abc123def";
        let out = tool_input_text("Bash", &json!({"command": cmd})).unwrap();
        for leaked in ["機密檔案內容", "hunter2pw", "TopSecret1", "abc123def"] {
            assert!(!out.contains(leaked), "{out}");
        }
        assert!(out.contains(REMOVED));
        let out = tool_input_text("PowerShell", &json!({"command": "$a = @'\n內文abc\n'@"})).unwrap();
        assert!(!out.contains("內文abc"), "{out}");
    }

    #[test]
    fn content_keys_removed_and_limit_applied() {
        let out = tool_input_text("Other", &json!({"new_string": "body", "apiKey": "k-123456", "q": "a".repeat(5000)})).unwrap();
        assert!(!out.contains("body") && !out.contains("k-123456"));
        assert_eq!(out.chars().count(), TOOL_INPUT_LIMIT);
        // JSON 字串形式的參數
        assert_eq!(tool_input_text("exec_command", &json!(r#"{"cmd":["git","status"]}"#)).unwrap(), "git status");
    }
}
