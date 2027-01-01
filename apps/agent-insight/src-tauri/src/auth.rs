//! 管理者密碼：雜湊由管理者寫在設定檔（scrypt$<salt hex>$<hash hex>，與 AgentMonitor 格式相同）。
use std::time::{Duration, Instant};

const MAX_FAILURES: u32 = 5;
const LOCK: Duration = Duration::from_secs(30);

fn params(len: usize) -> Option<scrypt::Params> {
    // 與 Node scryptSync 預設相同：N=2^14、r=8、p=1
    scrypt::Params::new(14, 8, 1, len).ok()
}

pub fn verify_hash(password: &str, stored: &str) -> bool {
    let mut it = stored.trim().split('$');
    let (Some("scrypt"), Some(salt), Some(hash), None) = (it.next(), it.next(), it.next(), it.next()) else { return false };
    let (Ok(salt), Ok(expected)) = (hex::decode(salt), hex::decode(hash)) else { return false };
    if expected.len() < 16 || expected.len() > 64 {
        return false;
    }
    let Some(p) = params(expected.len()) else { return false };
    let mut out = vec![0u8; expected.len()];
    if scrypt::scrypt(password.as_bytes(), &salt, &p, &mut out).is_err() {
        return false;
    }
    out.iter().zip(&expected).fold(0u8, |d, (a, b)| d | (a ^ b)) == 0
}

pub fn hash_password(password: &str) -> anyhow::Result<String> {
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).map_err(|e| anyhow::anyhow!("Failed to get random bytes: {e}"))?;
    let mut out = [0u8; 32];
    scrypt::scrypt(password.as_bytes(), &salt, &params(32).expect("fixed parameters"), &mut out).map_err(|e| anyhow::anyhow!("Hashing failed: {e}"))?;
    Ok(format!("scrypt${}${}", hex::encode(salt), hex::encode(out)))
}

/// 失敗節流（記憶體內，重啟即重置）
#[derive(Default)]
pub struct Throttle {
    failures: u32,
    locked_until: Option<Instant>,
}

impl Throttle {
    pub fn verify(&mut self, input: &str, stored: &str) -> Result<bool, String> {
        let now = Instant::now();
        if let Some(until) = self.locked_until {
            if now < until {
                return Err(format!("Too many incorrect passwords; try again in {} seconds", (until - now).as_secs() + 1));
            }
        }
        let ok = !input.is_empty() && input.chars().count() <= 128 && verify_hash(input, stored);
        if ok {
            self.failures = 0;
        } else {
            self.failures += 1;
            if self.failures >= MAX_FAILURES {
                self.failures = 0;
                self.locked_until = Some(now + LOCK);
            }
        }
        Ok(ok)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_throttle() {
        let h = hash_password("測試用密碼1234").unwrap();
        assert!(verify_hash("測試用密碼1234", &h));
        assert!(!verify_hash("other", &h));
        assert!(!verify_hash("x", "plaintext"));
        let mut t = Throttle::default();
        for _ in 0..5 {
            assert_eq!(t.verify("wrong", &h), Ok(false));
        }
        assert!(t.verify("測試用密碼1234", &h).is_err());
    }

    /// 以 Node scryptSync('agent-insight', Buffer.from('00112233445566778899aabbccddeeff','hex'), 32) 產生
    #[test]
    fn matches_node_scrypt() {
        let stored = include_str!("../tests/node-scrypt.txt");
        assert!(verify_hash("agent-insight", stored));
    }
}
