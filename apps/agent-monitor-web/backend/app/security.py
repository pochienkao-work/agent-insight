"""密碼雜湊與登入權杖。

密碼雜湊格式與 AgentMonitor（apps/agent-monitor/src/main/admin-auth.ts）相同：
    scrypt$<salt hex>$<hash hex>，scrypt 參數為 Node `scryptSync` 預設值（N=16384, r=8, p=1），金鑰長度 32 bytes。
如此 `admin` 可以直接複製 AgentMonitor 管理者密碼的雜湊。
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time

SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_KEYLEN = 16384, 8, 1, 32

MIN_PASSWORD_LENGTH = 4  # 與 AgentMonitor 管理者密碼一致（假設 A9）
MAX_PASSWORD_LENGTH = 128

# AgentMonitor 在「管理者密碼從未變更」時使用的程式預設密碼（見其 admin-auth.ts 的 DEFAULT_ADMIN_PASSWORD）。
# 規格已確認 admin 在此情況沿用該預設值；此常數僅供播種使用，不得寫入日誌、README 或規格書。
AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD = "#6225"


def _scrypt(password: str, salt: bytes, keylen: int = SCRYPT_KEYLEN) -> bytes:
    return hashlib.scrypt(
        password.encode("utf-8"), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P, dklen=keylen, maxmem=64 * 1024 * 1024
    )


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    return f"scrypt${salt.hex()}${_scrypt(password, salt).hex()}"


def is_valid_hash_format(stored: object) -> bool:
    if not isinstance(stored, str):
        return False
    parts = stored.split("$")
    if len(parts) != 3 or parts[0] != "scrypt":
        return False
    try:
        bytes.fromhex(parts[1])
        bytes.fromhex(parts[2])
    except ValueError:
        return False
    return bool(parts[1]) and bool(parts[2])


def verify_hash(password: str, stored: object) -> bool:
    if not is_valid_hash_format(stored):
        return False
    _, salt_hex, hash_hex = str(stored).split("$")
    expected = bytes.fromhex(hash_hex)
    actual = _scrypt(password, bytes.fromhex(salt_hex), len(expected))
    return hmac.compare_digest(expected, actual)


# 帳號不存在時仍做一次雜湊比對，避免以回應時間推測帳號是否存在
_DUMMY_HASH = hash_password("dummy-password-for-timing")


def verify_against_dummy(password: str) -> None:
    verify_hash(password, _DUMMY_HASH)


# ---- 登入權杖：base64url(payload JSON).base64url(HMAC-SHA256) ----

def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def password_stamp(password_hash: str) -> str:
    """密碼雜湊的短指紋：變更密碼後，舊權杖隨即失效。"""
    return hashlib.sha256(password_hash.encode("utf-8")).hexdigest()[:16]


def sign_token(secret: str, user_id: int, pw_stamp: str, hours: int, now: float | None = None) -> str:
    exp = int((now if now is not None else time.time()) + hours * 3600)
    body = _b64(json.dumps({"uid": user_id, "pv": pw_stamp, "exp": exp}, separators=(",", ":")).encode("utf-8"))
    sig = _b64(hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest())
    return f"{body}.{sig}"


def read_token(secret: str, token: str | None, now: float | None = None) -> dict | None:
    """驗證簽章與有效期限；失敗回傳 None（不拋例外）。"""
    if not token or token.count(".") != 1:
        return None
    body, sig = token.split(".")
    expected = _b64(hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        payload = json.loads(_unb64(body))
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(payload, dict) or not isinstance(payload.get("uid"), int) or not isinstance(payload.get("exp"), int):
        return None
    if payload["exp"] < (now if now is not None else time.time()):
        return None
    return payload
