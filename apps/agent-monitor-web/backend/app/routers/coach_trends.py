"""月度快照、成長趨勢與 MVP 指標 API（FR-501～503）。

- 管理員：建立月度快照（只能對已結束的月份）、列出快照、量測 KPI。
- 本人／管理員：成長趨勢（authorize_subject，稽核）。
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from .. import auth
from ..auth import CurrentUser, require_user
from ..coach import access, audit, batch, kpi, snapshots, trends

user_router = APIRouter(prefix="/coach")
admin_router = APIRouter(prefix="/admin/coach")


def _admin(user: CurrentUser = Depends(auth.require_admin)) -> CurrentUser:
    return user


class SnapshotBody(BaseModel):
    month: str


@admin_router.post("/snapshots", status_code=201)
def create_snapshot(body: SnapshotBody, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    pools, settings = request.app.state.pools, request.app.state.settings
    try:
        out = snapshots.create_for_month(pools, settings, body.month, admin.account)
    except batch.RunInProgress as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except snapshots.SnapshotError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    audit.record(request, admin, "snapshot.create", detail={"month": body.month, "created": out["created"], "users": out["users"]})
    return out


@admin_router.get("/snapshots")
def list_snapshots(request: Request, _: CurrentUser = Depends(_admin)) -> list[dict]:
    return snapshots.list_months(request.app.state.pools)


@admin_router.get("/kpi")
def get_kpi(request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    return kpi.measure(request.app.state.pools)


def _trend(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    access.authorize_subject(request, user, subject_user_id, "subject.trends")
    return trends.trend(request.app.state.pools, subject_user_id)


@user_router.get("/me/trends")
def my_trends(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _trend(request, user, user.id)


@user_router.get("/subjects/{user_id}/trends")
def subject_trends(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _trend(request, user, user_id)
