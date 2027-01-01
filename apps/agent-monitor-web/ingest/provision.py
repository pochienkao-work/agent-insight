"""配發 AgentInsight：一次完成 Token 配發與 config.json 產生。只用標準函式庫。

單人：python provision.py --base-url https://ingest.example.internal --hostname <電腦名稱> --os-user <帳號>
批次：python provision.py --base-url https://ingest.example.internal --csv users.csv   # 欄位 hostname,osUser

管理者密碼以互動方式輸入，或由環境變數 AGENT_INSIGHT_ADMIN_PW 提供；不接受指令列參數。
產出 <out>/<電腦名稱>_<帳號>/config.json，內含明文 Token：以安全管道交付到使用者的
%APPDATA%\\AgentInsight\\config.json，交付後刪除本機副本。
"""
from __future__ import annotations

import argparse
import csv
import getpass
import hashlib
import json
import os
import re
import secrets
import sys
from pathlib import Path
from urllib.parse import urlsplit

from issue_token import issue

HERE = Path(__file__).resolve().parent
MIN_PASSWORD = 12


def check_base_url(url: str) -> str:
    """與 AgentInsight 用戶端相同規則：非本機只允許 HTTPS，網址不得帶帳密。"""
    u = urlsplit(url.strip())
    local = u.hostname in ("localhost", "127.0.0.1", "::1")
    if not u.hostname or u.username or u.password or not (u.scheme == "https" or (u.scheme == "http" and local)):
        sys.exit("--base-url 必須是 https://（僅本機位址可用 http://），且不可包含帳號或密碼")
    return url.strip().rstrip("/")


def password_hash(password: str) -> str:
    """格式與參數須與用戶端一致：scrypt$<salt hex>$<hash hex>，N=16384、r=8、p=1、32 bytes。"""
    salt = secrets.token_bytes(16)
    key = hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${key.hex()}"


def read_password() -> str:
    pw = os.environ.get("AGENT_INSIGHT_ADMIN_PW")
    if pw is None:
        pw = getpass.getpass("管理者密碼：")
        if pw != getpass.getpass("再次輸入："):
            sys.exit("兩次輸入不一致")
    if len(pw) < MIN_PASSWORD:
        sys.exit(f"管理者密碼至少 {MIN_PASSWORD} 個字元")
    return pw


def config_dir(out: Path, hostname: str, os_user: str) -> Path:
    return out / re.sub(r"[^\w.-]", "_", f"{hostname}_{os_user}")


def main() -> None:
    p = argparse.ArgumentParser(description="配發 AgentInsight Token 並產生 config.json")
    p.add_argument("--base-url", required=True)
    p.add_argument("--hostname")
    p.add_argument("--os-user")
    p.add_argument("--csv", type=Path, help="批次清單，標題列為 hostname,osUser")
    p.add_argument("--tokens", type=Path, default=HERE / "secrets" / "tokens.json")
    p.add_argument("--out", type=Path, default=HERE / "secrets" / "provisioned")
    p.add_argument("--days", type=int, default=365)
    a = p.parse_args()

    if a.csv:
        if a.hostname or a.os_user:
            sys.exit("--csv 不可與 --hostname／--os-user 併用")
        with a.csv.open(encoding="utf-8-sig", newline="") as f:
            users = [((r.get("hostname") or "").strip(), (r.get("osUser") or "").strip()) for r in csv.DictReader(f)]
    else:
        users = [((a.hostname or "").strip(), (a.os_user or "").strip())]
    if not users or not all(h and u for h, u in users):
        sys.exit("缺少電腦名稱或帳號（請提供 --hostname 與 --os-user，或含 hostname,osUser 標題列的 --csv）")

    base_url = check_base_url(a.base_url)
    # 全部檢查通過才配發，避免做到一半留下沒有設定檔的 Token
    targets = [config_dir(a.out, h, u) / "config.json" for h, u in users]
    if len(set(targets)) != len(targets):
        sys.exit("清單內有重複的電腦／帳號")
    existing = [str(t) for t in targets if t.exists()]
    if existing:
        sys.exit("設定檔已存在（重新配發前請先撤銷舊 Token 並刪除舊檔）：\n" + "\n".join(existing))
    admin_hash = password_hash(read_password())

    for (hostname, os_user), target in zip(users, targets):
        target.parent.mkdir(parents=True, exist_ok=True)
        config = {
            "ingest": {"baseUrl": base_url, "apiToken": issue(a.tokens, hostname, os_user, a.days)},
            "admin": {"passwordHash": admin_hash},
            "scan": {"intervalMinutes": 10},
        }
        target.write_text(json.dumps(config, indent=2), encoding="utf-8")
        print(f"已產生 {target}")


if __name__ == "__main__":
    main()
