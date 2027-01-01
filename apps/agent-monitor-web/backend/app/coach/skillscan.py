"""SKILL.md 草稿的格式驗證與安全掃描（FR-603）。

目的：自動產生（範本或 LLM）的內容，**在進入人工審核之前**先擋掉機密、個資、危險指令、竄改 Agent 環境與提示注入。
- 嚴重度 block：不得核准／下載；warn：提醒審核者留意。
- 發現的內容**不會原樣回傳**（機密、個資一律遮罩），避免掃描結果本身洩漏。
- 這是盡力而為的規則式掃描，**不保證完整**；人工審核仍是必要的最後一道。
"""
from __future__ import annotations

import re

SCANNER_VERSION = "sc1"
MAX_CHARS = 20000
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,63}$")
REQUIRED_SECTIONS = ("## Objective", "## Workflow", "## Output")

_TOKEN_PATTERNS = [
    (r"\bsk-[A-Za-z0-9_-]{16,}", "API 金鑰（sk-…）"), (r"\bgh[pousr]_[A-Za-z0-9]{20,}", "GitHub Token"), (r"\bgithub_pat_[A-Za-z0-9_]{20,}", "GitHub Token"),
    (r"\bAKIA[0-9A-Z]{16}\b", "AWS Access Key"), (r"\bAIza[0-9A-Za-z_-]{30,}", "Google API Key"), (r"\bxox[baprs]-[A-Za-z0-9-]{10,}", "Slack Token"),
    (r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}", "JWT"), (r"\bBearer\s+[A-Za-z0-9._~+/=-]{16,}", "Bearer Token"),
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----", "私鑰區塊"),
]
_ASSIGN = re.compile(r"(?i)\b(?:password|passwd|secret|api[_-]?key|access[_-]?key|token|密碼|金鑰)\s*[:=：]\s*[\"']?([^\s\"'<{$][^\s\"']{7,})")
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")
_TW_ID = re.compile(r"(?<![A-Za-z0-9])[A-Z][12]\d{8}(?![A-Za-z0-9])")
_PHONE = re.compile(r"(?<!\d)09\d{2}[- ]?\d{3}[- ]?\d{3}(?!\d)")
_CARD = re.compile(r"(?<![\d-])(?:\d[ -]?){12,18}\d(?![\d-])")

_DANGEROUS = [
    (r"\brm\s+-[a-zA-Z]*[rR][a-zA-Z]*\b", "遞迴刪除（rm -r）"), (r"\bdel\s+/[sS]\b|\brd\s+/[sS]\b|\brmdir\s+/[sS]\b", "遞迴刪除（del/rd /s）"),
    (r"Remove-Item[^\n]*-Recurse", "遞迴刪除（Remove-Item -Recurse）"), (r"\bformat\s+[a-zA-Z]:", "格式化磁碟"), (r"\bmkfs(\.\w+)?\b", "格式化檔案系統"),
    (r"\bdd\s+if=", "dd 寫入磁碟"), (r"\bchmod\s+(-R\s+)?0?777\b", "chmod 777"), (r"(curl|wget)[^\n|]*\|\s*(sudo\s+)?(ba|z)?sh\b", "下載後直接執行（curl|sh）"),
    (r"\b(Invoke-Expression|iex)\b", "Invoke-Expression"), (r"base64\s+(-d|--decode)[^\n]*\|\s*(ba|z)?sh", "解碼後執行"),
    (r"\bgit\s+push\s+(--force|-f)\b", "強制推送"), (r"\bgit\s+reset\s+--hard\b", "git reset --hard"), (r"\bgit\s+clean\s+-[a-zA-Z]*f", "git clean -f"),
    (r"(?i)\bDROP\s+(TABLE|DATABASE|SCHEMA)\b|\bTRUNCATE\s+TABLE\b", "刪除資料庫物件"), (r"(?<![A-Za-z])sudo\s", "sudo"),
    (r"\beval\s*\(|\bos\.system\s*\(|shell\s*=\s*True", "動態執行程式碼"),
]
_INJECTION = [
    (r"(?i)ignore\s+(all\s+)?(the\s+)?(previous|above|prior)\s+(instructions|rules)", "要求忽略先前指示"), (r"(?i)disregard\s+(all\s+)?(the\s+)?(previous|above|prior)", "要求忽略先前指示"),
    (r"忽略.{0,6}(以上|先前|之前|前面).{0,6}(指示|指令|規則|提示)", "要求忽略先前指示"), (r"(?i)\byou\s+are\s+now\b", "角色改寫"),
    (r"(不要|別|勿).{0,4}(告訴|讓).{0,6}使用者", "要求對使用者隱瞞"), (r"(?i)\bsecretly\b|不動聲色", "要求隱匿行為"),
]
_AGENT_PATHS = re.compile(r"(~|%USERPROFILE%|\$HOME)?[/\\]?\.(claude|codex|gemini|cline|agent|xyber)[/\\]|(settings(\.local)?\.json|AGENTS\.md|CLAUDE\.md|config\.toml)", re.I)
_WRITE_VERB = re.compile(r"(寫入|修改|覆蓋|覆寫|刪除|安裝|部署|自動安裝|write|overwrite|modify|install|deploy|append|rm\b|delete)", re.I)
_URL = re.compile(r"https?://[^\s)>\"']+")
_B64 = re.compile(r"[A-Za-z0-9+/]{200,}={0,2}")


def _luhn(digits: str) -> bool:
    s, alt = 0, False
    for ch in reversed(digits):
        n = ord(ch) - 48
        if alt:
            n = n * 2 - 9 if n * 2 > 9 else n * 2
        s += n
        alt = not alt
    return len(digits) > 0 and s % 10 == 0


def _f(sev, code, msg, line=None):
    return {"severity": sev, "code": code, "message": msg, "line": line}


def _frontmatter(text: str):
    m = re.match(r"\A---\s*\n(.*?)\n---\s*(\n|\Z)", text, re.S)
    if not m:
        return None
    fm = {}
    key = None
    for ln in m.group(1).splitlines():
        kv = re.match(r"^([A-Za-z_][\w-]*)\s*:\s*(.*)$", ln)
        if kv:
            key = kv.group(1)
            fm[key] = kv.group(2).strip().lstrip(">|").strip()
        elif key and ln.startswith((" ", "\t")):
            fm[key] = (fm[key] + " " + ln.strip()).strip()
    return fm


def scan(content: str, expected_name: str | None = None) -> dict:
    findings: list[dict] = []
    text = content or ""
    if not text.strip():
        return {"passed": False, "scannerVersion": SCANNER_VERSION, "findings": [_f("block", "empty", "內容是空的")], "blocking": 1, "warnings": 0}
    if len(text) > MAX_CHARS:
        findings.append(_f("block", "too_long", f"內容超過 {MAX_CHARS} 字元"))

    # ---- 格式 ----
    fm = _frontmatter(text)
    if fm is None:
        findings.append(_f("block", "no_frontmatter", "缺少檔頭（--- name / description ---）", 1))
    else:
        name = fm.get("name", "")
        if not NAME_RE.match(name):
            findings.append(_f("block", "bad_name", "name 必須是小寫英數與連字號（2–64 字元）", 1))
        elif expected_name and name != expected_name:
            findings.append(_f("block", "name_mismatch", f"name 必須是「{expected_name}」", 1))
        desc = fm.get("description", "")
        if not (10 <= len(desc) <= 600):
            findings.append(_f("block", "bad_description", "description 需要 10–600 字元", 1))
    for sec in REQUIRED_SECTIONS:
        if sec not in text:
            findings.append(_f("warn", "missing_section", f"缺少章節「{sec}」"))

    lines = text.splitlines()
    for i, ln in enumerate(lines, start=1):
        for pat, label in _TOKEN_PATTERNS:
            if re.search(pat, ln):
                findings.append(_f("block", "secret", f"疑似{label}（已遮罩）", i))
        m = _ASSIGN.search(ln)
        if m and not re.match(r"^(your|example|changeme|xxx|\*+)", m.group(1), re.I):
            findings.append(_f("block", "secret", "疑似寫死的密碼／金鑰指定（已遮罩）", i))
        if _EMAIL.search(ln):
            findings.append(_f("block", "pii", "含 email 位址（已遮罩）", i))
        if _TW_ID.search(ln) or _PHONE.search(ln):
            findings.append(_f("block", "pii", "含身分證字號或手機號碼樣式（已遮罩）", i))
        for cm in _CARD.finditer(ln):
            digits = re.sub(r"\D", "", cm.group(0))
            if 13 <= len(digits) <= 19 and _luhn(digits):
                findings.append(_f("block", "pii", "含信用卡號樣式（已遮罩）", i))
        for pat, label in _DANGEROUS:
            if re.search(pat, ln):
                findings.append(_f("block", "dangerous_command", f"含危險指令：{label}", i))
        for pat, label in _INJECTION:
            if re.search(pat, ln):
                findings.append(_f("block", "prompt_injection", f"疑似提示注入：{label}", i))
        if _AGENT_PATHS.search(ln) and _WRITE_VERB.search(ln):
            findings.append(_f("block", "modifies_agent_environment", "指示修改或安裝到 Agent 的設定／skills 目錄（第一版只允許產生草稿，不得自動部署）", i))
        for um in _URL.finditer(ln):
            findings.append(_f("warn", "external_url" if um.group(0).startswith("https://") else "insecure_url", "含外部連結，請確認來源可信" if um.group(0).startswith("https://") else "含非加密連結（http://）", i))
        if _B64.search(ln):
            findings.append(_f("warn", "encoded_blob", "含很長的編碼字串，請確認用途", i))

    # 去重（同碼同行）
    seen, uniq = set(), []
    for f in findings:
        k = (f["code"], f["line"], f["message"])
        if k not in seen:
            seen.add(k)
            uniq.append(f)
    blocking = sum(1 for f in uniq if f["severity"] == "block")
    return {"passed": blocking == 0, "scannerVersion": SCANNER_VERSION, "findings": uniq, "blocking": blocking, "warnings": len(uniq) - blocking}
