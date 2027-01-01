//! 敏感資料遮罩（規則沿用 AgentMonitor privacy/mask.ts）。
//! 注意：原規則在 JavaScript 中 \b、\w、\d 只認 ASCII；這裡一律寫成明確字元集合，避免中文緊鄰時漏遮。
//! 已知限制：姓名不遮罩；自然語言直接說出的密碼無法辨識；地址只涵蓋常見台灣樣式。
use fancy_regex::{Captures, Regex, RegexBuilder};
use std::sync::LazyLock;

fn tag(kind: &str) -> String {
    format!("[已遮罩:{kind}]")
}

pub(crate) fn re(pattern: &str) -> Regex {
    RegexBuilder::new(pattern).backtrack_limit(50_000_000).build().expect("fixed pattern")
}

/// 取代全部符合處；遮罩引擎出錯時整段捨棄，寧可少存也不外洩
pub(crate) fn replace(s: String, r: &Regex, f: impl Fn(&Captures) -> String) -> String {
    match r.try_replacen(&s, 0, |c: &Captures| f(c)) {
        Ok(std::borrow::Cow::Borrowed(_)) => s,
        Ok(std::borrow::Cow::Owned(o)) => o,
        Err(_) => tag("遮罩處理失敗，內容未保存"),
    }
}

fn group<'a>(c: &'a Captures, i: usize) -> &'a str {
    c.get(i).map(|m| m.as_str()).unwrap_or("")
}

fn luhn_valid(digits: &str) -> bool {
    let mut sum = 0;
    for (i, b) in digits.bytes().rev().enumerate() {
        let mut n = (b - b'0') as u32;
        if i % 2 == 1 {
            n *= 2;
            if n > 9 {
                n -= 9;
            }
        }
        sum += n;
    }
    !digits.is_empty() && sum % 10 == 0
}

fn tw_id_valid(id: &str) -> bool {
    const LETTERS: &str = "ABCDEFGHJKLMNPQRSTUVXYWZIO";
    let Some(first) = id.chars().next().and_then(|c| LETTERS.find(c)) else { return false };
    let code = 10 + first as u32;
    let mut digits = vec![code / 10, code % 10];
    digits.extend(id.chars().skip(1).filter_map(|c| c.to_digit(10)));
    let weights = [1, 9, 8, 7, 6, 5, 4, 3, 2, 1, 1];
    digits.len() == 11 && digits.iter().zip(weights).map(|(d, w)| d * w).sum::<u32>() % 10 == 0
}

static PLACEHOLDER: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"^[*xX•·]+$",
        r"^[<{$%\[(]",
        r"(?i)^(null|true|false|none|undefined|nil|your[_-]|example|changeme|change-me|password)$",
        r"(?i)^process\.env|^os\.environ|^getenv",
        r"^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+$",
        r"^[A-Za-z]+(?:_[A-Za-z]+)+$",
        r"^[a-z]+(?:[A-Z][a-z]+)+$",
    ]
    .iter()
    .map(|p| re(p))
    .collect()
});

fn looks_like_placeholder(v: &str) -> bool {
    let t = v.trim();
    let t = t.strip_prefix(['"', '\'']).unwrap_or(t);
    let t = t.strip_suffix(['"', '\'']).unwrap_or(t);
    t.chars().count() < 3 || t.contains("已遮罩") || t.contains('(') || PLACEHOLDER.iter().any(|r| r.is_match(t).unwrap_or(false))
}

static CONNECTION_STRING: LazyLock<Regex> = LazyLock::new(|| re(r"(://[^\s:/@]+:)([^\s@/]+)(@)"));
static TOKENS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    const B: &str = "(?<![A-Za-z0-9_])";
    const E: &str = "(?![A-Za-z0-9_])";
    [
        format!("{B}sk-[A-Za-z0-9_-]{{16,}}"),
        format!("{B}gh[pousr]_[A-Za-z0-9]{{20,}}"),
        format!("{B}github_pat_[A-Za-z0-9_]{{20,}}"),
        format!("{B}AKIA[0-9A-Z]{{16}}{E}"),
        format!("{B}AIza[0-9A-Za-z_-]{{30,}}"),
        format!("{B}xox[baprs]-[A-Za-z0-9-]{{10,}}"),
        format!(r"{B}eyJ[A-Za-z0-9_-]{{8,}}\.[A-Za-z0-9_-]{{8,}}\.[A-Za-z0-9_-]{{8,}}"),
    ]
    .iter()
    .map(|p| re(p))
    .collect()
});
static BEARER: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?<![A-Za-z0-9_])(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})"));
static ASSIGNMENT: LazyLock<Regex> = LazyLock::new(|| {
    re(r#"(?i)((?:[A-Za-z0-9_.-]*)(?:password|passwd|passphrase|pwd|secret|api[_-]?key|apikey|access[_-]?key|token|密碼|金鑰|密鑰)["']?\s*(?:[:=：]|=>)\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;"'`)}\]]+)"#)
});
static PASSWORD_HEAD: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)passw|pwd|passphrase|密碼"));
static EMAIL: LazyLock<Regex> = LazyLock::new(|| re(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}"));
static CARD: LazyLock<Regex> = LazyLock::new(|| re(r"(?<![0-9-])(?:[0-9][ -]?){12,18}[0-9](?![0-9-])"));
static TW_ID: LazyLock<Regex> = LazyLock::new(|| re(r"(?<![A-Za-z0-9])[A-Z][12][0-9]{8}(?![A-Za-z0-9])"));
static PHONES: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"(?<![0-9+])\+886[- ]?[0-9]{1,3}(?:[- ]?[0-9]{3,4}){2}(?![0-9])",
        r"(?<![0-9])09[0-9]{2}[- ]?[0-9]{3}[- ]?[0-9]{3}(?![0-9])",
        r"(?<![0-9])\(?0[2-8][0-9]?\)?[- ]?[0-9]{3,4}[- ]?[0-9]{4}(?![0-9])",
    ]
    .iter()
    .map(|p| re(p))
    .collect()
});
static TW_ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
    re(concat!(
        "(?:[臺台]北|新北|桃園|[臺台]中|[臺台]南|高雄|基隆|新竹|嘉義|苗栗|彰化|南投|雲林|屏東|宜蘭|花蓮|[臺台]東|澎湖|金門|連江)[縣市]",
        r"(?:[一-龥]{1,4}[區鄉鎮市])?[一-龥0-9]{1,12}?(?:路|街|大道)",
        r"(?:[一二三四五六七八九十0-9]+段)?(?:[0-9]+巷)?(?:[0-9]+弄)?[0-9]+號(?:之[0-9]+)?(?:[0-9]+樓)?(?:之[0-9]+)?"
    ))
});

/// 遮罩一段文字；可重複套用，結果不變
pub fn mask_text(input: &str) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut s = input.to_string();
    s = replace(s, &CONNECTION_STRING, |c| {
        if looks_like_placeholder(group(c, 2)) { group(c, 0).into() } else { format!("{}{}{}", group(c, 1), tag("密碼"), group(c, 3)) }
    });
    for r in TOKENS.iter() {
        s = replace(s, r, |_| tag("金鑰"));
    }
    s = replace(s, &BEARER, |c| {
        if looks_like_placeholder(group(c, 2)) { group(c, 0).into() } else { format!("{}{}", group(c, 1), tag("金鑰")) }
    });
    s = replace(s, &ASSIGNMENT, |c| {
        let (head, value) = (group(c, 1), group(c, 2));
        if looks_like_placeholder(value) {
            return group(c, 0).into();
        }
        let kind = if PASSWORD_HEAD.is_match(head).unwrap_or(false) { "密碼" } else { "金鑰" };
        format!("{head}{}", tag(kind))
    });
    s = replace(s, &EMAIL, |_| tag("Email"));
    s = replace(s, &CARD, |c| {
        let m = group(c, 0);
        let digits: String = m.chars().filter(char::is_ascii_digit).collect();
        if !(13..=19).contains(&digits.len()) || !luhn_valid(&digits) {
            return m.into();
        }
        // 13 位純數字且落在 2000–2049 年的毫秒時間戳，視為時間戳
        if digits.len() == 13 && m == digits && digits.parse::<u64>().is_ok_and(|v| (946_684_800_000..=2_524_608_000_000).contains(&v)) {
            return m.into();
        }
        tag("信用卡")
    });
    s = replace(s, &TW_ID, |c| if tw_id_valid(group(c, 0)) { tag("身分證") } else { group(c, 0).into() });
    for r in PHONES.iter() {
        s = replace(s, r, |_| tag("電話"));
    }
    replace(s, &TW_ADDRESS, |_| tag("地址"))
}

#[cfg(test)]
mod tests {
    use super::*;

    // 以下全部是合成的假資料
    #[test]
    fn masks_secrets_and_pii() {
        let cases = [
            ("金鑰sk-abcdefghijklmnop1234 用完", "sk-abc"),
            ("用ghp_abcdefghijklmnopqrstuvwxyz0123 推送", "ghp_"),
            ("AKIAABCDEFGHIJKLMNOP", "AKIA"),
            ("Authorization: Bearer abcdefghijklmnop1234567890", "abcdefghij"),
            ("DB_PASSWORD=Sup3rS3cret!", "Sup3r"),
            ("postgres://app:p4ssw0rdX@db.example.com/x", "p4ssw0rdX"),
            ("聯絡 someone@example.com", "someone@"),
            ("卡號 4111 1111 1111 1111 到期", "4111 1111"),
            ("身分證A123456789。", "A123456789"),
            ("手機0912-345-678", "0912-345"),
            ("電話(02) 2345-6789", "2345-6789"),
            ("寄到台北市中正區重慶南路一段122號3樓", "重慶南路"),
        ];
        for (input, leaked) in cases {
            let out = mask_text(input);
            assert!(!out.contains(leaked), "{input} → {out}");
            assert!(out.contains("已遮罩"), "{input} → {out}");
            assert_eq!(mask_text(&out), out, "冪等：{input}");
        }
    }

    #[test]
    fn keeps_non_secrets() {
        for s in [
            "api_key = self.api_key",
            "token = getToken()",
            "password=<你的密碼>",
            "PASSWORD=${DB_PASSWORD}",
            "時間戳 1767139200000",
            "版本 2026-12-31，共 1234567890 筆",
            "task-runner sk-short",
        ] {
            assert_eq!(mask_text(s), s);
        }
    }

    #[test]
    fn handles_large_text_without_giving_up() {
        let big = "一般內容 line 0123-4567 abc ".repeat(8000) + "secret=Zz9Zz9Zz9";
        let out = mask_text(&big);
        assert!(!out.contains("遮罩處理失敗"));
        assert!(!out.contains("Zz9Zz9"));
    }
}
