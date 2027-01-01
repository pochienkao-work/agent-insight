//! 寫入本機 SQLite 前的清理：移除內容 → 遮罩 → 限長。規則沿用 AgentMonitor，一律套用。
pub mod mask;
pub mod tool_input;

/// 工具執行結果與 thinking 的單筆上限（字元）
pub const LOCAL_CONTENT_LIMIT: usize = 10_000;

/// 依字元數截斷，保留開頭；回傳（內容, 是否截斷）
pub fn truncate_chars(s: &str, limit: usize) -> (String, bool) {
    match s.char_indices().nth(limit) {
        None => (s.to_string(), false),
        Some((i, _)) => (s[..i].to_string(), true),
    }
}
