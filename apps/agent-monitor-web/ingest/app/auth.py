"""API Token 驗證。服務端只存 SHA-256 雜湊，並綁定 (hostname, os_user)。

每次請求重新讀取檔案（依修改時間快取），撤銷或新增 Token 不需重啟。
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import threading
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

log = logging.getLogger("ingest.auth")


@dataclass(frozen=True)
class Identity:
    hostname: str
    os_user: str


class TokenStore:
    def __init__(self, path: Path):
        self.path = path
        self._stamp: tuple[int, int] | None = None
        self._tokens: list[dict] = []
        self._lock = threading.Lock()  # 多個請求執行緒可能同時重讀

    def _load(self) -> list[dict]:
        with self._lock:
            return self._reload()

    def _reload(self) -> list[dict]:
        try:
            stat = self.path.stat()
            stamp = (stat.st_mtime_ns, stat.st_size)
            if stamp != self._stamp:
                self._tokens = json.loads(self.path.read_text(encoding="utf-8"))["tokens"]
                self._stamp = stamp
        except (OSError, ValueError, KeyError, TypeError) as e:
            # 讀不到或格式錯誤時一律拒絕
            log.error("無法讀取 Token 檔：%s", type(e).__name__)
            self._stamp, self._tokens = None, []
        return self._tokens

    def verify(self, token: str) -> Identity | None:
        digest = hashlib.sha256(token.encode()).hexdigest()
        now = datetime.now(timezone.utc)
        for entry in self._load():
            if not hmac.compare_digest(str(entry.get("sha256", "")), digest):
                continue
            expires = entry.get("expiresAt")
            if expires:
                try:
                    if datetime.fromisoformat(str(expires).replace("Z", "+00:00")) <= now:
                        return None
                except (ValueError, TypeError):
                    return None
            if not entry.get("hostname") or not entry.get("osUser"):
                return None
            return Identity(entry["hostname"], entry["osUser"])
        return None
