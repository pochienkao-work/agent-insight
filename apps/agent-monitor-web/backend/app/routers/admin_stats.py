"""全體統計（FR-06）：僅管理者。涵蓋 AgentMonitor 的各項數據，並依使用者、電腦、Agent 來源拆分。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from .. import auth
from ..db import dict_exec
from ..queries import overview as q_overview
from ..queries.scope import identity_key
from ..scoping import RANGE_PATTERN, Ctx, get_ctx

router = APIRouter(prefix="/admin/stats", dependencies=[Depends(auth.require_admin)])


def _owners(request: Request) -> dict[str, tuple[int, str]]:
    with request.app.state.pools.write.connection() as conn:
        rows = dict_exec(
            conn, "SELECT m.hostname, m.os_user, u.id, u.account FROM user_machine m JOIN app_user u ON u.id = m.user_id", None
        ).fetchall()
    return {identity_key(r["hostname"], r["os_user"]): (r["id"], r["account"]) for r in rows}


@router.get("/summary")
def summary(request: Request, range: str = Query("7d", pattern=RANGE_PATTERN), ctx: Ctx = Depends(get_ctx)) -> dict:
    owners = _owners(request)
    with request.app.state.pools.read.connection() as conn:
        return q_overview.get_admin_summary(conn, ctx.scope, ctx.tz, range, owners)
