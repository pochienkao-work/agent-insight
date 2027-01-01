//! 各來源共用：列舉檔案、動作分類、SKILL.md 與 patch 路徑辨識。
use crate::privacy::mask::re;
use fancy_regex::Regex;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

/// 遞迴找出符合條件的檔案（路徑, 大小, mtime 毫秒）；讀不到的目錄略過
pub fn walk_files(dir: &Path, matches: &dyn Fn(&str) -> bool) -> Vec<(PathBuf, u64, i64)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for e in entries.flatten() {
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_dir() {
                stack.push(e.path());
            } else if kind.is_file() && matches(&e.file_name().to_string_lossy()) {
                if let Some((size, mtime)) = stat(&e.path()) {
                    out.push((e.path(), size, mtime));
                }
            }
        }
    }
    out.sort_by_cached_key(|f| collation_key(&f.0.to_string_lossy()));
    out
}

/// 近似 AgentMonitor 的 `localeCompare` 順序：標點 < 數字 < 字母、大小寫最後才比。
/// 專案顯示路徑取自第一個處理到的檔案，主 Session 檔（`<id>.jsonl`）必須排在子 Agent 目錄（`<id>/…`）之前。
fn collation_key(path: &str) -> (Vec<(u8, u32)>, Vec<bool>) {
    const PUNCTUATION: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    let primary = path.chars().map(|c| match PUNCTUATION.find(c) {
        Some(i) => (0, i as u32),
        None if c.is_numeric() => (1, c as u32),
        None => (2, c.to_lowercase().next().unwrap_or(c) as u32),
    });
    (primary.collect(), path.chars().map(char::is_uppercase).collect())
}

pub fn stat(path: &Path) -> Option<(u64, i64)> {
    let m = std::fs::metadata(path).ok().filter(|m| m.is_file())?;
    let mtime = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64;
    Some((m.len(), mtime))
}

/// 非空字串
pub fn s(v: &Value) -> Option<&str> {
    v.as_str().filter(|x| !x.is_empty())
}

/// 非負數值，其他一律 0
pub fn n(v: &Value) -> i64 {
    v.as_f64().filter(|x| x.is_finite() && *x >= 0.0).map(|x| x as i64).unwrap_or(0)
}

pub const COMMAND_TOOLS: &[&str] = &["Bash", "PowerShell", "shell_command", "exec_command", "shell", "exec", "run_command", "run_shell_command"];

fn bounded(p: &str) -> Regex {
    re(&format!(r#"(?i)(?:^|[\s;&|("'`])(?:{p})(?![A-Za-z0-9_-])"#))
}

static ACTIONS: LazyLock<Vec<(&'static str, Vec<Regex>)>> = LazyLock::new(|| {
    let list = |v: &[&str]| v.iter().map(|p| bounded(p)).collect::<Vec<_>>();
    vec![
        ("test", list(&[
            r"(?:pytest|py\.test|vitest|jest|mocha|phpunit|rspec|ctest)",
            r"(?:npx\s+)?playwright\s+test",
            r"cypress\s+run",
            r"(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|test:[A-Za-z0-9_:-]+)",
            r"(?:dotnet|go|cargo|mvn|gradle|gradlew|swift)\s+test",
            r"(?:python3?|py)\s+-m\s+(?:pytest|unittest)",
        ])),
        ("lint", list(&[
            r"(?:eslint|ruff|flake8|pylint|mypy|pyright|stylelint|golangci-lint|clippy|vue-tsc)",
            r"prettier\s+(?:--check|-c)",
            r"tsc\s+(?:[A-Za-z0-9_.=/-]+\s+)*--noEmit",
            r"(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:lint|typecheck|type-check)",
            r"cargo\s+clippy",
        ])),
        ("build", list(&[
            r"(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build",
            r"vite\s+build",
            r"(?:webpack|rollup|esbuild|msbuild|tsc)",
            r"(?:dotnet|cargo|go|gradle|gradlew)\s+build",
            r"mvn\s+(?:\S+\s+)*(?:package|compile|install)",
            r"docker\s+(?:compose\s+)?build",
        ])),
        ("commit", list(&[r"git\s+(?:-C\s+\S+\s+)?commit"])),
    ]
});

/// 只分類「執行指令」類工具；含 patch 內容者不分類
pub fn action_kind(tool: &str, args: &Value) -> Option<&'static str> {
    if !COMMAND_TOOLS.contains(&tool) {
        return None;
    }
    let text = match args {
        Value::String(t) => t.clone(),
        other => match ["command", "cmd", "CommandLine"].iter().find_map(|k| other.get(k)) {
            Some(Value::String(t)) => t.clone(),
            Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "),
            _ => other.to_string(),
        },
    };
    if text.is_empty() || text.contains("*** Begin Patch") {
        return None;
    }
    ACTIONS.iter().find(|(_, rs)| rs.iter().any(|r| r.is_match(&text).unwrap_or(false))).map(|(k, _)| *k)
}

static SKILL_FILE: LazyLock<Regex> = LazyLock::new(|| re(r#"(?i)([^\\/'"\s*:]+)[\\/]+SKILL\.md"#));

/// 文字中第一個 SKILL.md 的上層資料夾名稱
pub fn skill_name_in_text(text: &str) -> Option<String> {
    SKILL_FILE.captures(text).ok().flatten().and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
}

static PATCH_FILE: LazyLock<Regex> = LazyLock::new(|| re(r"(?m)^\*\*\* (?:Add|Update|Delete) File:[ \t]*(.+?)[ \t]*\r?$"));

/// patch 中所有被變更的檔案路徑（依序、去重）
pub fn patch_file_paths(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in PATCH_FILE.captures_iter(text).flatten() {
        let p = c.get(1).map(|m| m.as_str().trim_matches(['"', '\''])).unwrap_or("");
        if !p.is_empty() && !out.iter().any(|x| x == p) {
            out.push(p.to_string());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn classifies_commands() {
        assert_eq!(action_kind("Bash", &json!({"command": "cd x && cargo test"})), Some("test"));
        assert_eq!(action_kind("Bash", &json!({"command": "pnpm run lint"})), Some("lint"));
        assert_eq!(action_kind("run_command", &json!({"CommandLine": "npm run build"})), Some("build"));
        assert_eq!(action_kind("shell", &json!("git commit -m x")), Some("commit"));
        assert_eq!(action_kind("Read", &json!({"command": "pytest"})), None);
        assert_eq!(action_kind("Bash", &json!({"command": "ls pytest-data"})), None);
    }

    #[test]
    fn sorts_files_like_agent_monitor() {
        let mut v = vec![r"p\ab\subagents\agent-1.jsonl", r"p\ab.jsonl", r"p\Ab2.jsonl", r"p\a_b.jsonl"];
        v.sort_by_cached_key(|p| collation_key(p));
        assert_eq!(v, vec![r"p\a_b.jsonl", r"p\ab.jsonl", r"p\ab\subagents\agent-1.jsonl", r"p\Ab2.jsonl"]);
    }

    #[test]
    fn finds_skill_and_patch_paths() {
        assert_eq!(skill_name_in_text(r"C:\\x\\.claude\\skills\\dev-pilot\\SKILL.md").as_deref(), Some("dev-pilot"));
        assert_eq!(patch_file_paths("*** Begin Patch\n*** Add File: a.rs\n*** Update File: b.rs\n"), vec!["a.rs", "b.rs"]);
    }
}
