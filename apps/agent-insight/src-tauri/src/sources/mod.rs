//! 各來源 Agent 的紀錄讀取方式（口徑沿用 AgentMonitor，以 Rust 重寫）。
pub mod antigravity;
pub mod antigravity_db;
pub mod claude;
pub mod codex;
pub mod common;
pub mod copilot;
pub mod gemini;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Default, Clone, Copy, Debug, PartialEq)]
pub struct Usage {
    pub input: i64,
    pub output: i64,
    pub cache_creation: i64,
    pub cache_read: i64,
}

#[derive(Default, Clone, Debug)]
pub struct ToolCall {
    pub tool_use_id: String,
    pub name: String,
    pub file_path: Option<String>,
    pub skill_name: Option<String>,
    pub action_kind: Option<&'static str>,
    /// 原始參數；寫入前一律經 privacy::tool_input
    pub input: Option<serde_json::Value>,
}

#[derive(Default, Clone, Debug)]
pub struct Assistant {
    pub session_id: String,
    pub line_uuid: String,
    pub message_id: String,
    pub ts: String,
    pub cwd: Option<String>,
    pub model: Option<String>,
    pub request_id: Option<String>,
    pub skill: Option<String>,
    pub sidechain: bool,
    pub usage: Option<Usage>,
    pub text: String,
    pub tool_calls: Vec<ToolCall>,
    /// thinking 原文（只有保存設定開啟時才寫入）
    pub thinking: Option<String>,
}

#[derive(Default, Clone, Debug)]
pub struct Prompt {
    pub session_id: String,
    pub line_uuid: String,
    pub ts: String,
    pub cwd: Option<String>,
    pub sidechain: bool,
    pub text: String,
    pub command: Option<String>,
    pub keep_sidechain: bool,
}

#[derive(Clone, Debug)]
pub enum Event {
    Assistant(Box<Assistant>),
    Prompt(Prompt),
    /// 紀錄內的標題：custom 優先於 ai
    Title { session_id: String, title: String, custom: bool },
    /// 只補已寫入訊息缺少的 model 與用量
    Backfill { session_id: String, message_id: String, model: Option<String>, usage: Option<Usage> },
    /// 外部索引的標題：只更新已存在的 session
    SessionTitle { session_id: String, title: String },
    Subagent { session_id: String, parent_session_id: String, agent_name: Option<String> },
    /// 工具執行結果（只有保存設定開啟時才寫入）
    ToolResult { tool_use_id: String, content: String, is_error: bool },
    Ignored,
    Invalid,
}

#[derive(Clone, Debug, Default)]
pub struct SourceFile {
    pub path: PathBuf,
    pub group_key: String,
    pub subagent: bool,
    pub cwd: Option<String>,
    pub session_titles: Option<Arc<HashMap<String, String>>>,
    pub size: u64,
    pub mtime_ms: i64,
    /// 判斷檔案是否變動；有伴隨資料的來源用它一併偵測
    pub stamp: i64,
    pub companion_db: Option<PathBuf>,
    pub title: Option<String>,
    pub subagent_of: Option<(String, Option<String>)>,
}

pub struct Parsed {
    pub events: Vec<Event>,
    pub group_key: Option<String>,
    /// 伴隨資料暫時讀不到：下次一定重讀
    pub incomplete: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum ReadMode {
    /// 只會往後追加：以 byte offset 增量讀取、逐行解析
    Lines,
    /// 整檔重讀（寫入冪等）
    Whole,
}

pub struct Adapter {
    pub id: &'static str,
    pub mode: ReadMode,
    pub discover: fn(&Path) -> Vec<SourceFile>,
    pub parse_line: Option<fn(&str) -> Vec<Event>>,
    pub parse_file: Option<fn(&[u8], &SourceFile) -> Parsed>,
}

pub const CLAUDE: &str = "claude-code";

/// 依設定組出要掃描的來源與目錄；目錄不存在不是錯誤。彼此涵蓋的檔案由掃描器依路徑去重
pub fn roots(scan: &crate::config::ScanConfig) -> Vec<(&'static Adapter, PathBuf)> {
    let home = crate::config::home();
    let or = |v: &str, d: PathBuf| if v.is_empty() { d } else { PathBuf::from(v) };
    let gemini_home = home.join(".gemini");
    let app_data = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| home.join("AppData").join("Roaming"));
    let mut out = vec![
        (&claude::ADAPTER, or(&scan.projects_dir, home.join(".claude").join("projects"))),
        (&codex::ADAPTER, or(&scan.codex_dir, home.join(".codex").join("sessions"))),
        (&gemini::ADAPTER, or(&scan.gemini_dir, gemini_home.join("tmp"))),
        (&gemini::ADAPTER, gemini_home.clone()),
        (&antigravity::ADAPTER, or(&scan.antigravity_dir, gemini_home)),
        (&copilot::ADAPTER, or(&scan.copilot_dir, app_data.join("Code").join("User").join("workspaceStorage"))),
    ];
    if !scan.gemini_dir.is_empty() {
        out.push((&antigravity::ADAPTER, PathBuf::from(&scan.gemini_dir)));
    }
    out
}
