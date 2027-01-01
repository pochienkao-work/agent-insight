//! 啟動閘門：未配置或 Token 無效時阻擋採集；曾驗證成功、暫時斷線時維持離線採集。
use crate::config::Config;
use crate::db;
use rusqlite::Connection;
use serde::Serialize;

const VERIFIED_KEY: &str = "ingest.verifiedFingerprint";
/// 上報時被拒（身分與 Token 不符）的設定：單價查詢仍可能成功，須另外記住
const REJECTED_KEY: &str = "ingest.rejectedFingerprint";

pub fn reject(conn: &Connection, config: &Config) -> anyhow::Result<()> {
    db::set_setting(conn, VERIFIED_KEY, "")?;
    db::set_setting(conn, REJECTED_KEY, &config.fingerprint())
}

/// 使用者按「重新驗證」或重新啟動時再給一次機會
pub fn clear_rejection(conn: &Connection) -> anyhow::Result<()> {
    db::set_setting(conn, REJECTED_KEY, "")
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum GateState {
    Unconfigured,
    TokenInvalid,
    Unverified,
    Ready,
    Offline,
}

impl GateState {
    pub fn can_collect(self) -> bool {
        matches!(self, GateState::Ready | GateState::Offline)
    }
}

#[derive(Debug, PartialEq)]
pub enum Probe {
    Ok,
    Rejected,
    Unreachable,
}

pub fn classify_status(status: u16) -> Probe {
    match status {
        200..=299 => Probe::Ok,
        401 | 403 => Probe::Rejected,
        _ => Probe::Unreachable,
    }
}

pub fn http_client() -> anyhow::Result<reqwest::blocking::Client> {
    // 不跟隨轉址，避免 Authorization 與資料被帶到其他位址或降級成 HTTP
    Ok(reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(60))
        .build()?)
}

pub fn probe(config: &Config) -> Probe {
    let Ok(client) = http_client() else { return Probe::Unreachable };
    match client.get(format!("{}/api/ingest/pricing", config.ingest.base_url)).bearer_auth(&config.ingest.api_token).send() {
        Ok(r) => classify_status(r.status().as_u16()),
        Err(_) => Probe::Unreachable,
    }
}

/// 依探測結果決定狀態，並記住或撤銷「已驗證」指紋
pub fn resolve(conn: &Connection, config: &Config, probe: Probe) -> anyhow::Result<GateState> {
    let fp = config.fingerprint();
    let verified = db::get_setting(conn, VERIFIED_KEY)?.as_deref() == Some(fp.as_str());
    if db::get_setting(conn, REJECTED_KEY)?.as_deref() == Some(fp.as_str()) {
        return Ok(GateState::TokenInvalid);
    }
    Ok(match probe {
        Probe::Ok => {
            db::set_setting(conn, VERIFIED_KEY, &fp)?;
            GateState::Ready
        }
        Probe::Rejected => {
            // 撤銷：之後即使斷線也不得當成有效
            db::set_setting(conn, VERIFIED_KEY, "")?;
            GateState::TokenInvalid
        }
        Probe::Unreachable if verified => GateState::Offline,
        Probe::Unreachable => GateState::Unverified,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(token: &str) -> Config {
        let mut c = Config::default();
        c.ingest.base_url = "http://127.0.0.1:1".into();
        c.ingest.api_token = token.into();
        c
    }

    #[test]
    fn gate_transitions() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("t.db")).unwrap();
        let c = cfg("a");
        assert_eq!(resolve(&conn, &c, Probe::Unreachable).unwrap(), GateState::Unverified);
        assert_eq!(resolve(&conn, &c, Probe::Ok).unwrap(), GateState::Ready);
        assert_eq!(resolve(&conn, &c, Probe::Unreachable).unwrap(), GateState::Offline);
        // 換了 Token 就要重新驗證
        assert_eq!(resolve(&conn, &cfg("b"), Probe::Unreachable).unwrap(), GateState::Unverified);
        assert_eq!(resolve(&conn, &c, Probe::Rejected).unwrap(), GateState::TokenInvalid);
        assert_eq!(resolve(&conn, &c, Probe::Unreachable).unwrap(), GateState::Unverified);
        assert!(!GateState::TokenInvalid.can_collect() && !GateState::Unverified.can_collect());
        reject(&conn, &c).unwrap();
        assert_eq!(resolve(&conn, &c, Probe::Ok).unwrap(), GateState::TokenInvalid);
        clear_rejection(&conn).unwrap();
        assert_eq!(resolve(&conn, &c, Probe::Ok).unwrap(), GateState::Ready);
    }

    #[test]
    fn unreachable_server_is_probed_as_such() {
        assert_eq!(probe(&cfg("a")), Probe::Unreachable);
        assert_eq!(classify_status(401), Probe::Rejected);
        assert_eq!(classify_status(302), Probe::Unreachable);
    }
}
