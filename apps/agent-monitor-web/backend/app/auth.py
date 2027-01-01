"""認證服務：admin 播種、登入驗證、目前使用者與授權相依性。"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

from fastapi import Depends, HTTPException, Request

from . import security
from .db import Pools, dict_exec

SESSION_COOKIE = "amw_session"
ADMIN_ACCOUNT = "admin"
ADMIN_DISPLAY_NAME = "系統管理者"

# 讀取 AgentMonitor 管理者密碼雜湊的位置（apps/agent-monitor/src/main/settings.ts、admin-auth.ts）
_AGENT_MONITOR_HASH_SQL = "SELECT value FROM public.app_setting WHERE scope = 'global' AND key = 'admin.passwordHash'"


@dataclass
class Machine:
    hostname: str
    os_user: str


@dataclass
class CurrentUser:
    id: int
    account: str
    display_name: str
    role: str
    password_hash: str = field(repr=False, default="")
    machines: list[Machine] = field(default_factory=list)

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"


def load_agent_monitor_admin_hash(pools: Pools) -> str | None:
    """唯讀讀取 AgentMonitor 的管理者密碼雜湊；沒有紀錄或格式不符回傳 None。"""
    with pools.read.connection() as conn:
        row = conn.execute(_AGENT_MONITOR_HASH_SQL).fetchone()
    value = row[0] if row else None
    return value if security.is_valid_hash_format(value) else None


def seed_admin(pools: Pools, source_hash: Callable[[Pools], str | None] = load_agent_monitor_admin_hash) -> bool:
    """首次啟動時建立 admin（方案 A：一次性複製，之後與 AgentMonitor 各自獨立）。
    已存在 admin 則不動作（冪等）。回傳本次是否新建立。"""
    with pools.write.connection() as conn:
        exists = conn.execute("SELECT 1 FROM app_user WHERE lower(account) = %s", (ADMIN_ACCOUNT,)).fetchone()
    if exists:
        return False
    password_hash = source_hash(pools) or security.hash_password(security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD)
    with pools.write.connection() as conn:
        cur = conn.execute(
            "INSERT INTO app_user (account, display_name, password_hash, role) VALUES (%s, %s, %s, 'admin') "
            "ON CONFLICT DO NOTHING",
            (ADMIN_ACCOUNT, ADMIN_DISPLAY_NAME, password_hash),
        )
        return cur.rowcount == 1


def _load_user(pools: Pools, where: str, param: object) -> CurrentUser | None:
    with pools.write.connection() as conn:
        row = dict_exec(conn, 
            f"SELECT id, account, display_name, role, password_hash, is_active FROM app_user WHERE {where}", (param,)
        ).fetchone()
        if not row or not row["is_active"]:
            return None
        machines = dict_exec(conn, 
            "SELECT hostname, os_user FROM user_machine WHERE user_id = %s ORDER BY hostname, os_user", (row["id"],)
        ).fetchall()
    return CurrentUser(
        id=row["id"],
        account=row["account"],
        display_name=row["display_name"],
        role=row["role"],
        password_hash=row["password_hash"],
        machines=[Machine(m["hostname"], m["os_user"]) for m in machines],
    )


def authenticate(pools: Pools, account: str, password: str) -> CurrentUser | None:
    """帳號＋密碼驗證；失敗（含帳號不存在、已停用）一律回傳 None。不做失敗鎖定（規格已確認）。"""
    account = (account or "").strip()
    password = (password or "")[: security.MAX_PASSWORD_LENGTH]
    user = _load_user(pools, "lower(account) = lower(%s)", account) if account else None
    if user is None:
        security.verify_against_dummy(password)
        return None
    if not password or not security.verify_hash(password, user.password_hash):
        return None
    return user


def get_user_by_id(pools: Pools, user_id: int) -> CurrentUser | None:
    return _load_user(pools, "id = %s", user_id)


def set_password(pools: Pools, user_id: int, new_password: str) -> None:
    with pools.write.connection() as conn:
        conn.execute(
            "UPDATE app_user SET password_hash = %s, updated_at = now() WHERE id = %s",
            (security.hash_password(new_password), user_id),
        )


def validate_new_password(new_password: object, current: str | None = None) -> str:
    if (
        not isinstance(new_password, str)
        or len(new_password) < security.MIN_PASSWORD_LENGTH
        or len(new_password) > security.MAX_PASSWORD_LENGTH
    ):
        raise ValueError(f"新密碼長度必須在 {security.MIN_PASSWORD_LENGTH} 到 {security.MAX_PASSWORD_LENGTH} 個字元之間")
    if current is not None and new_password == current:
        raise ValueError("新密碼不可與目前密碼相同")
    return new_password


# ---- FastAPI 相依性 ----

def require_user(request: Request) -> CurrentUser:
    settings = request.app.state.settings
    payload = security.read_token(settings.secret_key, request.cookies.get(SESSION_COOKIE))
    if payload is None:
        raise HTTPException(status_code=401, detail="請先登入")
    user = get_user_by_id(request.app.state.pools, payload["uid"])
    if user is None or security.password_stamp(user.password_hash) != payload.get("pv"):
        raise HTTPException(status_code=401, detail="登入已失效，請重新登入")
    return user


def require_admin(user: CurrentUser = Depends(require_user)) -> CurrentUser:
    if not user.is_admin:
        raise HTTPException(status_code=403, detail="需要系統管理者權限")
    return user
