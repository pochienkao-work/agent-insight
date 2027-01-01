"""Agent Coaching 管理者專用 API：團隊與成員歷史（FR-007）、未對應資料（FR-006）、稽核查詢（FR-004）。
全部需要 require_admin；團隊與成員的異動都會寫入稽核。"""
from __future__ import annotations

import threading
from datetime import date, datetime, timedelta, timezone

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, field_validator

from .. import auth
from ..auth import CurrentUser
from ..coach import audit, batch, queries
from ..coach.identity import subject_code, unmapped_identities
from ..db import dict_exec

router = APIRouter(prefix="/admin/coach")


def _admin(user: CurrentUser = Depends(auth.require_admin)) -> CurrentUser:
    return user


def _pools(request: Request):
    return request.app.state.pools


class TeamBody(BaseModel):
    name: str
    description: str = Field(default="", max_length=500)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = v.strip()
        if not v or len(v) > 100:
            raise ValueError("團隊名稱不可為空，長度上限 100")
        return v


class TeamPatch(BaseModel):
    name: str | None = None
    description: str | None = Field(default=None, max_length=500)
    is_active: bool | None = Field(default=None, alias="isActive")

    model_config = {"populate_by_name": True}

    @field_validator("name")
    @classmethod
    def _name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if not v or len(v) > 100:
            raise ValueError("團隊名稱不可為空，長度上限 100")
        return v


class MemberBody(BaseModel):
    user_id: int = Field(alias="userId")
    valid_from: date | None = Field(default=None, alias="validFrom")

    model_config = {"populate_by_name": True}


class EndBody(BaseModel):
    valid_to: date | None = Field(default=None, alias="validTo")

    model_config = {"populate_by_name": True}


def _team_row(row: dict, current: int, total: int) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "isActive": row["is_active"],
        "createdAt": row["created_at"].isoformat(),
        "currentMembers": current,
        "totalMemberships": total,
    }


def _get_team(conn: psycopg.Connection, team_id: int) -> dict:
    row = dict_exec(conn, "SELECT id, name, description, is_active, created_at FROM coach_team WHERE id = %s", (team_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="找不到此團隊")
    return row


def _team_counts(conn: psycopg.Connection, team_id: int) -> tuple[int, int]:
    r = conn.execute(
        "SELECT count(*) FILTER (WHERE valid_from <= current_date AND (valid_to IS NULL OR valid_to > current_date)), count(*) "
        "FROM coach_team_member WHERE team_id = %s",
        (team_id,),
    ).fetchone()
    return r[0], r[1]


def _member_rows(conn: psycopg.Connection, team_id: int, at: date | None, secret: str) -> list[dict]:
    rows = dict_exec(
        conn,
        "SELECT m.id, m.user_id, u.account, u.display_name, m.valid_from, m.valid_to, "
        "       (m.valid_from <= current_date AND (m.valid_to IS NULL OR m.valid_to > current_date)) AS is_current "
        "FROM coach_team_member m JOIN app_user u ON u.id = m.user_id "
        "WHERE m.team_id = %(t)s AND (%(at)s::date IS NULL OR (m.valid_from <= %(at)s AND (m.valid_to IS NULL OR m.valid_to > %(at)s))) "
        "ORDER BY m.valid_from DESC, m.id DESC",
        {"t": team_id, "at": at},
    ).fetchall()
    return [
        {
            "id": r["id"],
            "userId": r["user_id"],
            "account": r["account"],
            "displayName": r["display_name"],
            "subjectCode": subject_code(secret, r["user_id"]),
            "validFrom": r["valid_from"].isoformat(),
            "validTo": r["valid_to"].isoformat() if r["valid_to"] else None,
            "isCurrent": r["is_current"],
        }
        for r in rows
    ]


@router.get("/teams")
def list_teams(request: Request, _: CurrentUser = Depends(_admin)) -> list[dict]:
    with _pools(request).write.connection() as conn:
        teams = dict_exec(conn, "SELECT id, name, description, is_active, created_at FROM coach_team ORDER BY lower(name)").fetchall()
        return [_team_row(t, *_team_counts(conn, t["id"])) for t in teams]


@router.post("/teams", status_code=201)
def create_team(body: TeamBody, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    try:
        with _pools(request).write.connection() as conn:
            row = dict_exec(
                conn,
                "INSERT INTO coach_team (name, description) VALUES (%s, %s) RETURNING id, name, description, is_active, created_at",
                (body.name, body.description.strip()),
            ).fetchone()
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail="此團隊名稱已存在") from None
    audit.record(request, admin, "team.create", detail={"teamId": row["id"], "name": row["name"]})
    return _team_row(row, 0, 0)


@router.patch("/teams/{team_id}")
def update_team(team_id: int, body: TeamPatch, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    try:
        with _pools(request).write.connection() as conn:
            before = _get_team(conn, team_id)
            conn.execute(
                "UPDATE coach_team SET name = COALESCE(%s, name), description = COALESCE(%s, description), "
                "is_active = COALESCE(%s, is_active), updated_at = now() WHERE id = %s",
                (body.name, body.description.strip() if body.description is not None else None, body.is_active, team_id),
            )
            after = _get_team(conn, team_id)
            counts = _team_counts(conn, team_id)
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail="此團隊名稱已存在") from None
    changes = {k: {"from": before[k], "to": after[k]} for k in ("name", "description", "is_active") if before[k] != after[k]}
    audit.record(request, admin, "team.update", detail={"teamId": team_id, "changes": changes})
    return _team_row(after, *counts)


@router.get("/teams/{team_id}/members")
def list_members(
    team_id: int,
    request: Request,
    at: date | None = Query(default=None, description="只列出該日期仍有效的成員；省略則列出全部歷史"),
    _: CurrentUser = Depends(_admin),
) -> dict:
    secret = request.app.state.settings.secret_key
    with _pools(request).write.connection() as conn:
        team = _get_team(conn, team_id)
        return {"team": _team_row(team, *_team_counts(conn, team_id)), "members": _member_rows(conn, team_id, at, secret)}


@router.post("/teams/{team_id}/members", status_code=201)
def add_member(team_id: int, body: MemberBody, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    secret = request.app.state.settings.secret_key
    with _pools(request).write.connection() as conn:
        team = _get_team(conn, team_id)
        if not team["is_active"]:
            raise HTTPException(status_code=400, detail="此團隊已停用，無法新增成員")
        user = dict_exec(conn, "SELECT id, account, role FROM app_user WHERE id = %s", (body.user_id,)).fetchone()
        if not user:
            raise HTTPException(status_code=404, detail="找不到此使用者")
        start = body.valid_from or date.today()
        overlap = conn.execute(
            "SELECT 1 FROM coach_team_member WHERE team_id = %s AND user_id = %s AND (valid_to IS NULL OR valid_to > %s)",
            (team_id, body.user_id, start),
        ).fetchone()
        if overlap:
            raise HTTPException(status_code=409, detail="此使用者在該團隊於這個日期之後已有有效的成員期間，請先結束既有期間")
        conn.execute("INSERT INTO coach_team_member (team_id, user_id, valid_from) VALUES (%s, %s, %s)", (team_id, body.user_id, start))
        members = _member_rows(conn, team_id, None, secret)
    audit.record(
        request, admin, "team.member.add", subject_user_id=body.user_id,
        detail={"teamId": team_id, "team": team["name"], "validFrom": start.isoformat()},
    )
    return {"members": members}


@router.post("/teams/{team_id}/members/{member_id}/end")
def end_member(team_id: int, member_id: int, body: EndBody, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    """結束成員期間（valid_to 不含）。不刪除紀錄，以保留歷史。"""
    secret = request.app.state.settings.secret_key
    with _pools(request).write.connection() as conn:
        team = _get_team(conn, team_id)
        row = dict_exec(
            conn, "SELECT id, user_id, valid_from, valid_to FROM coach_team_member WHERE id = %s AND team_id = %s", (member_id, team_id)
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="找不到此成員期間")
        if row["valid_to"] is not None:
            raise HTTPException(status_code=409, detail="此成員期間已結束")
        end = body.valid_to or date.today()
        if end <= row["valid_from"]:
            raise HTTPException(status_code=400, detail="結束日必須晚於生效日")
        conn.execute("UPDATE coach_team_member SET valid_to = %s WHERE id = %s", (end, member_id))
        members = _member_rows(conn, team_id, None, secret)
    audit.record(
        request, admin, "team.member.end", subject_user_id=row["user_id"],
        detail={"teamId": team_id, "team": team["name"], "validTo": end.isoformat()},
    )
    return {"members": members}


@router.get("/unmapped")
def unmapped(request: Request, _: CurrentUser = Depends(_admin)) -> list[dict]:
    """未對應任何 Web 使用者的（電腦, 帳號）：這些資料不納入個人評分（FR-006）。"""
    return unmapped_identities(_pools(request))


@router.get("/access-log")
def access_log(
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
    subject: int | None = Query(default=None, description="只看某位使用者（Web user id）被存取的紀錄"),
    action: str | None = Query(default=None, max_length=64),
    _: CurrentUser = Depends(_admin),
) -> list[dict]:
    return audit.list_entries(request, limit=limit, subject_user_id=subject, action=action)


# ---------------------------------------------------------------- 分析批次（FR-005）

MAX_PERIOD_DAYS = 400


class RunBody(BaseModel):
    period_from: datetime | None = Field(default=None, alias="periodFrom")
    period_to: datetime | None = Field(default=None, alias="periodTo")
    rule_set_id: int | None = Field(default=None, alias="ruleSetId")

    model_config = {"populate_by_name": True}


class ScheduleBody(BaseModel):
    enabled: bool
    hour: int = Field(ge=0, le=23)


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _resolve_period(request: Request, body: RunBody) -> tuple[datetime, datetime]:
    if body.period_from is None and body.period_to is None:
        return batch.default_period(datetime.now(timezone.utc), request.app.state.settings.default_timezone)
    if body.period_from is None or body.period_to is None:
        raise HTTPException(status_code=400, detail="資料期間需同時指定起訖，或兩者都省略（預設近 30 天）")
    f, t = _aware(body.period_from), _aware(body.period_to)
    if t <= f:
        raise HTTPException(status_code=400, detail="結束時間必須晚於開始時間")
    if t - f > timedelta(days=MAX_PERIOD_DAYS):
        raise HTTPException(status_code=400, detail=f"資料期間不可超過 {MAX_PERIOD_DAYS} 天")
    return f, t


def _start(request: Request, admin: CurrentUser, *, f: datetime, t: datetime, rule_set_id: int | None, rerun_of: int | None, wait: bool, action: str):
    pools = request.app.state.pools
    try:
        run_id = batch.create_run(
            pools, trigger="manual", triggered_by=admin.account, period_from=f, period_to=t, rule_set_id=rule_set_id, rerun_of=rerun_of
        )
    except batch.RunInProgress as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except batch.NotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    audit.record(request, admin, action, detail={"runId": run_id, "from": f.isoformat(), "to": t.isoformat()})
    if wait:
        return batch.execute_run(pools, run_id)
    threading.Thread(target=batch.execute_run, args=(pools, run_id), name=f"coach-run-{run_id}", daemon=True).start()
    return batch.get_run(pools, run_id)


@router.post("/runs", status_code=202)
def trigger_run(
    body: RunBody,
    request: Request,
    wait: bool = Query(default=False, description="同步等待批次完成（小資料或測試用）；預設背景執行"),
    admin: CurrentUser = Depends(_admin),
) -> dict:
    f, t = _resolve_period(request, body)
    return _start(request, admin, f=f, t=t, rule_set_id=body.rule_set_id, rerun_of=None, wait=wait, action="run.trigger")


@router.get("/runs")
def list_runs(request: Request, limit: int = Query(default=30, ge=1, le=200), _: CurrentUser = Depends(_admin)) -> list[dict]:
    return batch.list_runs(request.app.state.pools, limit)


@router.get("/runs/{run_id}")
def get_run(run_id: int, request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    try:
        return batch.get_run(request.app.state.pools, run_id)
    except batch.NotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


@router.post("/runs/{run_id}/rerun", status_code=202)
def rerun(run_id: int, request: Request, wait: bool = Query(default=False), admin: CurrentUser = Depends(_admin)) -> dict:
    """以相同期間與規則版本重跑（失敗後重試，或確認結果可重現）。"""
    try:
        src = batch.get_run(request.app.state.pools, run_id)
    except batch.NotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    if src["status"] == "running":
        raise HTTPException(status_code=409, detail="此批次仍在執行中")
    return _start(
        request, admin, f=datetime.fromisoformat(src["periodFrom"]), t=datetime.fromisoformat(src["periodTo"]),
        rule_set_id=src["ruleSetId"], rerun_of=run_id, wait=wait, action="run.rerun",
    )


@router.get("/schedule")
def get_schedule(request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    return {**batch.get_schedule(request.app.state.pools), "timezone": request.app.state.settings.default_timezone,
            "schedulerRunning": request.app.state.settings.coach_scheduler}


@router.put("/schedule")
def put_schedule(body: ScheduleBody, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    value = batch.set_schedule(request.app.state.pools, body.enabled, body.hour, admin.account)
    audit.record(request, admin, "schedule.update", detail=value)
    return {**value, "timezone": request.app.state.settings.default_timezone, "schedulerRunning": request.app.state.settings.coach_scheduler}


@router.get("/rule-sets")
def rule_sets(request: Request, _: CurrentUser = Depends(_admin)) -> list[dict]:
    return batch.list_rule_sets(request.app.state.pools)


@router.get("/feasibility")
def feasibility(request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    """資料可行性矩陣：靜態可偵測性＋最新批次的實際 coverage（跨使用者彙總，不含個人資料）。"""
    return queries.feasibility_overview(request.app.state.pools)


@router.get("/data-volume")
def data_volume(request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    return batch.data_volume(request.app.state.pools)
