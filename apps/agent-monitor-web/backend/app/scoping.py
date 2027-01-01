"""把「登入者＋請求參數」解析成查詢範圍（Scope）。所有資料查詢都經過這個單一入口。"""
from __future__ import annotations

from dataclasses import dataclass

from fastapi import Depends, HTTPException, Query, Request

from .auth import CurrentUser, require_user
from .db import dict_exec
from .queries.scope import Scope, identity_key
from .queries.timerange import valid_timezone

RANGE_PATTERN = "^(today|7d|30d|all)$"


@dataclass(frozen=True)
class Ctx:
    scope: Scope
    tz: str
    user: CurrentUser


def _machine_keys(request: Request, user_id: int) -> list[str] | None:
    with request.app.state.pools.write.connection() as conn:
        exists = conn.execute("SELECT 1 FROM app_user WHERE id = %s", (user_id,)).fetchone()
        if not exists:
            return None
        rows = dict_exec(conn, "SELECT hostname, os_user FROM user_machine WHERE user_id = %(u)s", {"u": user_id}).fetchall()
    return [identity_key(r["hostname"], r["os_user"]) for r in rows]


def build_scope(
    request: Request,
    user: CurrentUser,
    source: str | None,
    user_id: int | None,
    hostname: str | None,
    os_user: str | None,
) -> Scope:
    """一般使用者：只能是自己的（電腦, 帳號）；指定 user／hostname／osUser 一律 403（不得擴大或改變範圍）。
    管理者：預設全部；user 指定某位 Web 使用者（其全部對應），hostname／osUser 再縮小。"""
    if not user.is_admin:
        if user_id is not None or hostname or os_user:
            raise HTTPException(status_code=403, detail="一般使用者不可指定使用者或電腦篩選")
        keys = tuple(identity_key(m.hostname, m.os_user) for m in user.machines)
        return Scope(keys=keys).with_source(source)
    keys: tuple[str, ...] | None = None
    if user_id is not None:
        found = _machine_keys(request, user_id)
        if found is None:
            raise HTTPException(status_code=404, detail="找不到此使用者")
        keys = tuple(found)
    return Scope(keys=keys, hostname=(hostname or "").strip() or None, os_user=(os_user or "").strip() or None).with_source(source)


def get_ctx(
    request: Request,
    user: CurrentUser = Depends(require_user),
    source: str | None = Query(default=None, max_length=40),
    tz: str | None = Query(default=None, max_length=64),
    user_id: int | None = Query(default=None, alias="user"),
    hostname: str | None = Query(default=None, max_length=255),
    os_user: str | None = Query(default=None, alias="osUser", max_length=255),
) -> Ctx:
    settings = request.app.state.settings
    return Ctx(
        scope=build_scope(request, user, source, user_id, hostname, os_user),
        tz=valid_timezone(tz, settings.default_timezone),
        user=user,
    )
