"""配發 API Token：明文只在畫面顯示一次，檔案只存 SHA-256 雜湊。只用標準函式庫。

用法：python issue_token.py --tokens secrets/tokens.json --hostname <電腦名稱> --os-user <Windows 帳號> [--days 365]
撤銷：刪除該筆紀錄即可（服務不需重啟）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import secrets
from datetime import datetime, timedelta, timezone
from pathlib import Path


def issue(tokens: Path, hostname: str, os_user: str, days: int = 365) -> str:
    """寫入雜湊並回傳明文 Token（呼叫端負責安全交付）。"""
    data = json.loads(tokens.read_text(encoding="utf-8")) if tokens.exists() else {"tokens": []}
    token = secrets.token_urlsafe(32)
    now = datetime.now(timezone.utc)
    data["tokens"].append(
        {
            "sha256": hashlib.sha256(token.encode()).hexdigest(),
            "hostname": hostname,
            "osUser": os_user,
            "issuedAt": now.isoformat(timespec="seconds"),
            "expiresAt": (now + timedelta(days=days)).isoformat(timespec="seconds"),
        }
    )
    tokens.parent.mkdir(parents=True, exist_ok=True)
    tmp = tokens.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(tokens)
    return token


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--tokens", required=True, type=Path)
    p.add_argument("--hostname", required=True)
    p.add_argument("--os-user", required=True)
    p.add_argument("--days", type=int, default=365)
    a = p.parse_args()
    token = issue(a.tokens, a.hostname, a.os_user, a.days)
    print("API Token（只顯示這一次，請安全地交給使用者）：")
    print(token)


if __name__ == "__main__":
    main()
