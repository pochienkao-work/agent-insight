//! 資料來源缺口提示（規則沿用 AgentMonitor diagnostics/source-gaps.ts）。
//! 只描述事實與來源限制，只讀取檔案；資料沒有記錄不代表使用者沒有做。
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

const STALE_DAYS: u64 = 30;

#[derive(Serialize, Debug, PartialEq)]
pub struct SourceGap {
    pub source: &'static str,
    pub code: &'static str,
    /// info：來源本身的限制；attention：可能是設定問題
    pub level: &'static str,
    pub message: String,
    #[serde(rename = "howTo", skip_serializing_if = "Option::is_none")]
    pub how_to: Option<&'static str>,
}

#[derive(Default)]
pub struct Inputs {
    pub gemini_cli_present: bool,
    pub gemini_cli_idle_days: Option<u64>,
    /// None 代表無法判斷
    pub gemini_cli_telemetry: Option<bool>,
    pub antigravity_present: bool,
    pub codex_dir_present: bool,
    pub codex_rollout_files: usize,
}

pub fn evaluate(i: &Inputs) -> Vec<SourceGap> {
    let mut out = Vec::new();
    let mut add = |source, code, level, message: String, how_to| out.push(SourceGap { source, code, level, message, how_to });
    if i.antigravity_present {
        add("antigravity", "antigravity_unverified", "info",
            "Antigravity model and token values come from its conversation database; their meaning has not been checked against official documentation or its UI (unverified). Cost shows \"—\" where unavailable. The desktop app and CLI are unverified (no samples).".into(),
            Some("For models without a public price, an administrator can set a price mapping in AgentMonitorWeb. Mapped costs are marked as estimates and excluded from totals."));
    }
    if i.gemini_cli_present {
        match i.gemini_cli_idle_days {
            None => add("gemini", "gemini_cli_stale", "info", "The Gemini CLI folder exists but contains no conversation records.".into(), None),
            Some(d) if d > STALE_DAYS => add("gemini", "gemini_cli_stale", "info",
                format!("No new Gemini CLI conversations for {d} days. If you used it recently, you may have switched to another interface (e.g. Antigravity), or logging is off."), None),
            _ => {}
        }
        if i.gemini_cli_telemetry != Some(true) {
            add("gemini", "gemini_cli_no_telemetry", "info",
                "Local Gemini CLI records contain only your prompts, with no responses, tokens, or tool calls, so usage and behavior data is limited.".into(),
                Some("Gemini CLI can emit telemetry via the telemetry section of ~/.gemini/settings.json. Note: this app does not parse that output yet (no real samples to verify against), so enabling it will not fill the gap right away. Telemetry may include prompt content; check your company security policy first."));
        }
    }
    if !i.codex_dir_present {
        add("codex", "codex_dir_missing", "attention", "Codex record folder (~/.codex/sessions) not found. If you use Codex, it may be installed elsewhere.".into(), Some("You can set the folder with scan.codexDir in the config file."));
    } else if i.codex_rollout_files == 0 {
        add("codex", "codex_no_rollout", "info", "The Codex record folder exists but has no rollout files.".into(), None);
    }
    out
}

pub fn detect(codex_dir: &str) -> Vec<SourceGap> {
    let gemini = crate::config::home().join(".gemini");
    let codex = if codex_dir.is_empty() { crate::config::home().join(".codex").join("sessions") } else { codex_dir.into() };
    let tmp = gemini.join("tmp");
    let present = tmp.is_dir();
    let newest = if present {
        crate::sources::common::walk_files(&tmp, &|n| n.starts_with("session-") && n.ends_with(".jsonl")).into_iter().map(|f| f.2).max()
    } else {
        None
    };
    evaluate(&Inputs {
        gemini_cli_present: present,
        gemini_cli_idle_days: newest.map(|m| (chrono::Utc::now().timestamp_millis() - m).max(0) as u64 / 86_400_000),
        gemini_cli_telemetry: telemetry(&gemini.join("settings.json")),
        antigravity_present: gemini.join("antigravity").is_dir() || gemini.join("antigravity-ide").is_dir(),
        codex_dir_present: codex.is_dir(),
        codex_rollout_files: crate::sources::common::walk_files(&codex, &|n| n.starts_with("rollout-") && (n.ends_with(".jsonl") || n.ends_with(".jsonl.zst"))).len(),
    })
}

/// 只取 telemetry.enabled；其他內容（可能含憑證）不保留
fn telemetry(path: &Path) -> Option<bool> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    Some(v["telemetry"]["enabled"].as_bool().unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describes_only_observed_limits() {
        let codes = |i: Inputs| evaluate(&i).iter().map(|g| g.code).collect::<Vec<_>>();
        assert_eq!(codes(Inputs { codex_dir_present: true, codex_rollout_files: 1, ..Default::default() }), Vec::<&str>::new());
        assert_eq!(codes(Inputs::default()), vec!["codex_dir_missing"]);
        assert_eq!(
            codes(Inputs { gemini_cli_present: true, gemini_cli_idle_days: Some(31), gemini_cli_telemetry: Some(true), antigravity_present: true, codex_dir_present: true, ..Default::default() }),
            vec!["antigravity_unverified", "gemini_cli_stale", "codex_no_rollout"]
        );
    }
}
