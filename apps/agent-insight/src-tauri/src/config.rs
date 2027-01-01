//! 管理者配發的設定檔。Token 只存在記憶體與設定檔，不寫入日誌、資料庫或介面。
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub const DEFAULT_INTERVAL_MINUTES: u64 = 10;

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct IngestConfig {
    pub base_url: String,
    pub api_token: String,
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AdminConfig {
    pub password_hash: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct ScanConfig {
    pub interval_minutes: u64,
    pub projects_dir: String,
    pub codex_dir: String,
    pub gemini_dir: String,
    pub antigravity_dir: String,
    pub copilot_dir: String,
}

impl Default for ScanConfig {
    fn default() -> Self {
        Self {
            interval_minutes: DEFAULT_INTERVAL_MINUTES,
            projects_dir: String::new(),
            codex_dir: String::new(),
            gemini_dir: String::new(),
            antigravity_dir: String::new(),
            copilot_dir: String::new(),
        }
    }
}

#[derive(Deserialize, Clone, Default)]
#[serde(default)]
pub struct Config {
    pub ingest: IngestConfig,
    pub admin: AdminConfig,
    pub scan: ScanConfig,
}

fn env_dir(name: &str) -> PathBuf {
    std::env::var_os(name).map(PathBuf::from).unwrap_or_else(|| home().join(name))
}

pub fn home() -> PathBuf {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap_or_default()
}

pub fn config_path() -> PathBuf {
    std::env::var_os("AGENT_INSIGHT_CONFIG")
        .map(PathBuf::from)
        .unwrap_or_else(|| env_dir("APPDATA").join("AgentInsight").join("config.json"))
}

pub fn db_path() -> PathBuf {
    std::env::var_os("AGENT_INSIGHT_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| env_dir("LOCALAPPDATA").join("AgentInsight"))
        .join("agentinsight.db")
}

/// HTTPS 一律允許；HTTP 只允許本機位址
pub fn check_base_url(raw: &str) -> Result<(), String> {
    let url = reqwest::Url::parse(raw).map_err(|_| "Invalid Ingest Service URL".to_string())?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("The Ingest Service URL must not contain a username or password".into());
    }
    match (url.scheme(), url.host_str()) {
        ("https", Some(_)) => Ok(()),
        ("http", Some("localhost" | "127.0.0.1" | "[::1]")) => Ok(()),
        ("http", _) => Err("Only HTTPS is allowed for a non-local Ingest Service".into()),
        _ => Err("The Ingest Service URL must start with https://".into()),
    }
}

impl Config {
    pub fn load(path: &Path) -> Result<Config, String> {
        let text = std::fs::read_to_string(path).map_err(|_| format!("Config file not found: {}", path.display()))?;
        // 解析錯誤只回報位置，避免把內容（可能含 Token）帶進訊息
        let mut c: Config = serde_json::from_str(text.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("Invalid config file (line {})", e.line()))?;
        if c.ingest.base_url.trim().is_empty() || c.ingest.api_token.trim().is_empty() {
            return Err("Config file is missing ingest.baseUrl or ingest.apiToken".into());
        }
        if c.admin.password_hash.trim().is_empty() {
            return Err("Config file is missing admin.passwordHash".into());
        }
        c.ingest.base_url = c.ingest.base_url.trim().trim_end_matches('/').to_string();
        check_base_url(&c.ingest.base_url)?;
        c.scan.interval_minutes = c.scan.interval_minutes.clamp(1, 1440);
        Ok(c)
    }

    /// 只記錄指紋，用來判斷「這組網址＋Token 是否驗證成功過」
    pub fn fingerprint(&self) -> String {
        let mut h = Sha256::new();
        h.update(self.ingest.base_url.as_bytes());
        h.update([0]);
        h.update(self.ingest.api_token.as_bytes());
        hex::encode(h.finalize())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn https_rule() {
        assert!(check_base_url("https://ingest.example.internal").is_ok());
        for ok in ["http://localhost:8100", "http://127.0.0.1:8100", "http://[::1]:8100"] {
            assert!(check_base_url(ok).is_ok(), "{ok}");
        }
        for bad in ["http://ingest.example.internal", "http://10.0.0.5", "http://localhost.evil.example", "ftp://x", "not a url", "https://u:p@host"] {
            assert!(check_base_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn load_requires_all_fields_and_never_echoes_token() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("config.json");
        assert!(Config::load(&p).is_err());
        std::fs::write(&p, r#"{"ingest":{"baseUrl":"https://a.example","apiToken":"tok-secret"}}"#).unwrap();
        assert!(Config::load(&p).err().unwrap().contains("passwordHash"));
        std::fs::write(&p, r#"{"ingest":{"apiToken":"tok-secret" oops"#).unwrap();
        assert!(!Config::load(&p).err().unwrap().contains("tok-secret"));
        std::fs::write(&p, r#"{"ingest":{"baseUrl":"https://a.example/","apiToken":"t"},"admin":{"passwordHash":"x"}}"#).unwrap();
        let c = Config::load(&p).unwrap();
        assert_eq!(c.ingest.base_url, "https://a.example");
        assert_eq!(c.scan.interval_minutes, DEFAULT_INTERVAL_MINUTES);
    }
}
