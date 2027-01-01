"""資料查詢 API（FR-02）：同 AgentMonitor 的畫面功能，不含設定。範圍由 scoping.get_ctx 決定。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from ..coach import audit
from ..queries import overview as q_overview
from ..queries import sessions as q_sessions
from ..queries import stats as q_stats
from ..queries.scope import identity_key
from ..queries.timerange import resolve_range
from ..scoping import RANGE_PATTERN, Ctx, get_ctx

router = APIRouter(prefix="/data")


@router.get("/overview")
def overview(request: Request, ctx: Ctx = Depends(get_ctx)) -> dict:
    with request.app.state.pools.read.connection() as conn:
        return q_overview.get_overview(conn, ctx.scope, ctx.tz)


@router.get("/stats/tokens")
def tokens(request: Request, range: str = Query("today", pattern=RANGE_PATTERN), ctx: Ctx = Depends(get_ctx)) -> dict:
    with request.app.state.pools.read.connection() as conn:
        return q_stats.get_token_stats(conn, resolve_range(range, ctx.tz), ctx.scope)


@router.get("/stats/projects")
def projects(
    request: Request,
    range: str = Query("7d", pattern=RANGE_PATTERN),
    limit: int | None = Query(None, ge=1, le=200),
    ctx: Ctx = Depends(get_ctx),
) -> list[dict]:
    with request.app.state.pools.read.connection() as conn:
        return q_stats.get_project_stats(conn, resolve_range(range, ctx.tz), ctx.scope, limit)


@router.get("/stats/skills")
def skills(request: Request, range: str = Query("7d", pattern=RANGE_PATTERN), ctx: Ctx = Depends(get_ctx)) -> dict:
    with request.app.state.pools.read.connection() as conn:
        return q_stats.get_skill_stats(conn, resolve_range(range, ctx.tz), ctx.scope)


@router.get("/stats/hourly")
def hourly(request: Request, range: str = Query("7d", pattern=RANGE_PATTERN), ctx: Ctx = Depends(get_ctx)) -> dict:
    with request.app.state.pools.read.connection() as conn:
        return q_stats.get_hourly_stats(conn, resolve_range(range, ctx.tz), ctx.tz, ctx.scope)


@router.get("/sessions")
def sessions(
    request: Request,
    range: str = Query("all", pattern=RANGE_PATTERN),
    limit: int | None = Query(None, ge=1, le=200),
    offset: int | None = Query(None, ge=0),
    project_id: int | None = Query(None, alias="projectId"),
    q: str = Query("", max_length=200),
    ctx: Ctx = Depends(get_ctx),
) -> list[dict]:
    with request.app.state.pools.read.connection() as conn:
        return q_sessions.list_sessions(conn, ctx.scope, ctx.tz, range, limit, offset, project_id, q=q)


@router.get("/search")
def search(
    request: Request,
    q: str = Query("", max_length=200),
    range: str = Query("all", pattern=RANGE_PATTERN),
    limit: int | None = Query(None, ge=1, le=100),
    offset: int | None = Query(None, ge=0),
    ctx: Ctx = Depends(get_ctx),
) -> dict:
    with request.app.state.pools.read.connection() as conn:
        return q_sessions.search_messages(conn, ctx.scope, ctx.tz, q, range, limit, offset)


@router.get("/sessions/{session_id}")
def session_detail(session_id: str, request: Request, ctx: Ctx = Depends(get_ctx)) -> dict:
    with request.app.state.pools.read.connection() as conn:
        result = q_sessions.get_session_detail(conn, session_id, ctx.scope)
    if result is None:
        raise HTTPException(status_code=404, detail="找不到此 Session")  # 不在範圍內與不存在無從區分
    _audit_detail_view(request, ctx, result)
    return result


def _audit_detail_view(request: Request, ctx: Ctx, result: dict) -> None:
    """管理者檢視他人的指令／參數時寫稽核（不記錄內容）。"""
    s = result["session"]
    key = identity_key(s["hostname"], s["osUser"])
    if not ctx.user.is_admin or key in {identity_key(m.hostname, m.os_user) for m in ctx.user.machines}:
        return
    if not any(t["input"] for m in result["messages"] for t in m["toolCalls"]):
        return
    audit.record(request, ctx.user, "session_detail_view", subject_user_id=audit.owner_of(request, key), detail={"sessionId": s["sessionId"]})


@router.get("/sessions/{session_id}/outputs")
def session_outputs(session_id: str, request: Request, ctx: Ctx = Depends(get_ctx)) -> dict:
    with request.app.state.pools.read.connection() as conn:
        result = q_sessions.get_session_outputs(conn, session_id, ctx.scope)
    if result is None:
        raise HTTPException(status_code=404, detail="找不到此 Session")
    return result
