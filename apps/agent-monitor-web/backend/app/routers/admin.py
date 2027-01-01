"""管理者專用 API：Web 使用者（FR-04）與（電腦, 帳號）對應（FR-05）。全部需要 require_admin。"""
from __future__ import annotations

import re

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from .. import auth, security
from ..auth import ADMIN_ACCOUNT, CurrentUser
from ..db import dict_exec

router = APIRouter(prefix="/admin", dependencies=[Depends(auth.require_admin)])

_ACCOUNT_RE = re.compile(r"^[A-Za-z0-9._@-]{1,64}$")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")


def _clean_name(value: str, label: str) -> str:
    """電腦名稱／電腦帳號：去前後空白、不得為空、不得含控制字元（假設 A8：比對時不分大小寫）。"""
    v = (value or "").strip()
    if not v or len(v) > 255 or _CONTROL_RE.search(v):
        raise ValueError(f"{label}不可為空、不可含控制字元，長度上限 255")
    return v


class NewUser(BaseModel):
    account: str
    display_name: str = Field(default="", alias="displayName", max_length=100)
    password: str = Field(max_length=security.MAX_PASSWORD_LENGTH)

    model_config = {"populate_by_name": True}

    @field_validator("account")
    @classmethod
    def _account(cls, v: str) -> str:
        v = v.strip()
        if not _ACCOUNT_RE.match(v):
            raise ValueError("帳號只能使用英文、數字與 . _ @ -，長度 1 到 64")
        return v


class UserPatch(BaseModel):
    display_name: str | None = Field(default=None, alias="displayName", max_length=100)
    is_active: bool | None = Field(default=None, alias="isActive")

    model_config = {"populate_by_name": True}


class PasswordReset(BaseModel):
    new_password: str = Field(alias="newPassword", max_length=security.MAX_PASSWORD_LENGTH)

    model_config = {"populate_by_name": True}


class MachineBody(BaseModel):
    hostname: str
    os_user: str = Field(alias="osUser")

    model_config = {"populate_by_name": True}

    @field_validator("hostname")
    @classmethod
    def _host(cls, v: str) -> str:
        return _clean_name(v, "電腦名稱")

    @field_validator("os_user")
    @classmethod
    def _osu(cls, v: str) -> str:
        return _clean_name(v, "電腦帳號")


def _pools(request: Request):
    return request.app.state.pools


def _user_row(row: dict, machines: list[dict]) -> dict:
    return {
        "id": row["id"],
        "account": row["account"],
        "displayName": row["display_name"],
        "role": row["role"],
        "isActive": row["is_active"],
        "createdAt": row["created_at"].isoformat(),
        "machines": [{"id": m["id"], "hostname": m["hostname"], "osUser": m["os_user"]} for m in machines],
    }


def _fetch_user(conn: psycopg.Connection, user_id: int) -> dict | None:
    row = dict_exec(conn, 
        "SELECT id, account, display_name, role, is_active, created_at FROM app_user WHERE id = %s", (user_id,)
    ).fetchone()
    if not row:
        return None
    machines = dict_exec(conn, 
        "SELECT id, hostname, os_user FROM user_machine WHERE user_id = %s ORDER BY hostname, os_user", (user_id,)
    ).fetchall()
    return _user_row(row, machines)


def _get_or_404(conn: psycopg.Connection, user_id: int) -> dict:
    u = _fetch_user(conn, user_id)
    if u is None:
        raise HTTPException(status_code=404, detail="找不到此使用者")
    return u


def _machine_conflict(conn: psycopg.Connection, hostname: str, os_user: str, exclude_id: int | None = None) -> HTTPException:
    row = dict_exec(conn, 
        "SELECT u.account FROM user_machine m JOIN app_user u ON u.id = m.user_id "
        "WHERE lower(m.hostname) = lower(%s) AND lower(m.os_user) = lower(%s) AND (%s::bigint IS NULL OR m.id <> %s)",
        (hostname, os_user, exclude_id, exclude_id),
    ).fetchone()
    owner = f"（目前歸屬：{row['account']}）" if row else ""
    return HTTPException(status_code=409, detail=f"此電腦名稱與電腦帳號已對應給其他使用者{owner}")


@router.get("/users")
def list_users(request: Request) -> list[dict]:
    with _pools(request).write.connection() as conn:
        users = dict_exec(conn, 
            "SELECT id, account, display_name, role, is_active, created_at FROM app_user ORDER BY lower(account)"
        ).fetchall()
        machines = dict_exec(conn, "SELECT id, user_id, hostname, os_user FROM user_machine ORDER BY hostname, os_user").fetchall()
    by_user: dict[int, list[dict]] = {}
    for m in machines:
        by_user.setdefault(m["user_id"], []).append(m)
    return [_user_row(u, by_user.get(u["id"], [])) for u in users]


@router.post("/users", status_code=201)
def create_user(body: NewUser, request: Request) -> dict:
    try:
        password = auth.validate_new_password(body.password)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    # 本階段只能建立一般使用者；管理者為內建的 admin（規格：兩種角色、admin 預設帳號）
    try:
        with _pools(request).write.connection() as conn:
            row = conn.execute(
                "INSERT INTO app_user (account, display_name, password_hash, role) VALUES (%s, %s, %s, 'user') RETURNING id",
                (body.account, body.display_name.strip(), security.hash_password(password)),
            ).fetchone()
            return _get_or_404(conn, row[0])
    except psycopg.errors.UniqueViolation as e:
        raise HTTPException(status_code=409, detail="此帳號已存在") from e


@router.get("/users/{user_id}")
def get_user(user_id: int, request: Request) -> dict:
    with _pools(request).write.connection() as conn:
        return _get_or_404(conn, user_id)


@router.patch("/users/{user_id}")
def update_user(user_id: int, body: UserPatch, request: Request) -> dict:
    with _pools(request).write.connection() as conn:
        current = _get_or_404(conn, user_id)
        if body.is_active is False and current["account"].lower() == ADMIN_ACCOUNT:
            raise HTTPException(status_code=400, detail="內建的 admin 帳號不可停用")
        conn.execute(
            "UPDATE app_user SET display_name = COALESCE(%s, display_name), is_active = COALESCE(%s, is_active), "
            "updated_at = now() WHERE id = %s",
            (body.display_name.strip() if body.display_name is not None else None, body.is_active, user_id),
        )
        return _get_or_404(conn, user_id)


@router.delete("/users/{user_id}", status_code=204)
def delete_user(user_id: int, request: Request) -> None:
    """刪除使用者，同時刪除其（電腦, 帳號）對應；不影響 AgentMonitor 的資料（假設 A4）。"""
    with _pools(request).write.connection() as conn:
        current = _get_or_404(conn, user_id)
        if current["account"].lower() == ADMIN_ACCOUNT:
            raise HTTPException(status_code=400, detail="內建的 admin 帳號不可刪除")
        conn.execute("DELETE FROM app_user WHERE id = %s", (user_id,))


@router.post("/users/{user_id}/password")
def reset_password(user_id: int, body: PasswordReset, request: Request) -> dict:
    """管理者重設使用者密碼（忘記密碼的處理方式）；該使用者既有的登入工作階段隨即失效。"""
    try:
        password = auth.validate_new_password(body.new_password)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    with _pools(request).write.connection() as conn:
        _get_or_404(conn, user_id)
    auth.set_password(_pools(request), user_id, password)
    return {"ok": True}


@router.post("/users/{user_id}/machines", status_code=201)
def add_machine(user_id: int, body: MachineBody, request: Request) -> dict:
    with _pools(request).write.connection() as conn:
        _get_or_404(conn, user_id)
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO user_machine (user_id, hostname, os_user) VALUES (%s, %s, %s)",
                    (user_id, body.hostname, body.os_user),
                )
        except psycopg.errors.UniqueViolation:
            raise _machine_conflict(conn, body.hostname, body.os_user) from None
        return _get_or_404(conn, user_id)


@router.put("/machines/{machine_id}")
def update_machine(machine_id: int, body: MachineBody, request: Request) -> dict:
    with _pools(request).write.connection() as conn:
        row = conn.execute("SELECT user_id FROM user_machine WHERE id = %s", (machine_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="找不到此對應")
        try:
            with conn.transaction():
                conn.execute(
                    "UPDATE user_machine SET hostname = %s, os_user = %s WHERE id = %s",
                    (body.hostname, body.os_user, machine_id),
                )
        except psycopg.errors.UniqueViolation:
            raise _machine_conflict(conn, body.hostname, body.os_user, exclude_id=machine_id) from None
        return _get_or_404(conn, row[0])


@router.delete("/machines/{machine_id}", status_code=204)
def delete_machine(machine_id: int, request: Request) -> None:
    with _pools(request).write.connection() as conn:
        cur = conn.execute("DELETE FROM user_machine WHERE id = %s", (machine_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="找不到此對應")


@router.get("/known-machines")
def known_machines(request: Request) -> list[dict]:
    """AgentMonitor 資料庫內出現過的（電腦, 帳號），標示目前已對應給誰；供管理畫面挑選。
    來源為 public.session（唯讀池）。"""
    pools = _pools(request)
    with pools.read.connection() as conn:
        seen = dict_exec(conn, 
            "SELECT hostname, os_user, count(*) AS sessions, max(last_ts) AS last_seen "
            "FROM public.session GROUP BY hostname, os_user ORDER BY hostname, os_user"
        ).fetchall()
    with pools.write.connection() as conn:
        owners = dict_exec(conn, 
            "SELECT lower(m.hostname) AS h, lower(m.os_user) AS o, u.account FROM user_machine m JOIN app_user u ON u.id = m.user_id"
        ).fetchall()
    owner_by_key = {(o["h"], o["o"]): o["account"] for o in owners}
    return [
        {
            "hostname": s["hostname"],
            "osUser": s["os_user"],
            "sessions": s["sessions"],
            "lastSeen": s["last_seen"].isoformat() if s["last_seen"] else None,
            "owner": owner_by_key.get((s["hostname"].lower(), s["os_user"].lower())),
        }
        for s in seen
    ]
