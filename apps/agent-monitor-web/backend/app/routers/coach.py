"""Agent Coaching 使用者端 API（個人層級）。授權一律經 coach.access.authorize_subject：本人與管理員可讀，其他 403。

本步驟只提供身分概況（合併後的資料範圍）；分數、證據、建議等個人資料於後續步驟加入，沿用同一個授權入口。
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_user
from ..coach import access, queries
from ..coach.identity import merged_usage_summary
from ..db import dict_exec

router = APIRouter(prefix="/coach")


def _current_teams(request: Request, user_id: int) -> list[dict]:
    with request.app.state.pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT t.id, t.name, m.valid_from FROM coach_team_member m JOIN coach_team t ON t.id = m.team_id "
            "WHERE m.user_id = %s AND m.valid_from <= current_date AND (m.valid_to IS NULL OR m.valid_to > current_date) "
            "ORDER BY lower(t.name)",
            (user_id,),
        ).fetchall()
    return [{"id": r["id"], "name": r["name"], "since": r["valid_from"].isoformat()} for r in rows]


def _identity(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    subject = access.authorize_subject(request, user, subject_user_id, "subject.identity")
    pools = request.app.state.pools
    with pools.write.connection() as conn:
        machines = dict_exec(
            conn, "SELECT hostname, os_user FROM user_machine WHERE user_id = %s ORDER BY hostname, os_user", (subject_user_id,)
        ).fetchall()
    return {
        "subjectCode": subject.code,
        "machines": [{"hostname": m["hostname"], "osUser": m["os_user"]} for m in machines],
        "usage": merged_usage_summary(pools, subject_user_id),
        "teams": _current_teams(request, subject_user_id),
    }


@router.get("/me")
def my_identity(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _identity(request, user, user.id)


@router.get("/subjects/{user_id}/identity")
def subject_identity(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _identity(request, user, user_id)


@router.get("/me/coverage")
def my_coverage(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _coverage(request, user, user.id)


@router.get("/subjects/{user_id}/coverage")
def subject_coverage(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _coverage(request, user, user_id)


@router.get("/me/skills")
def my_skills(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _skills(request, user, user.id)


@router.get("/subjects/{user_id}/skills")
def subject_skills(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _skills(request, user, user_id)


def _coverage(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    subject = access.authorize_subject(request, user, subject_user_id, "subject.coverage")
    return {"subjectCode": subject.code, **queries.coverage_for_subject(request.app.state.pools, subject_user_id)}


def _skills(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    subject = access.authorize_subject(request, user, subject_user_id, "subject.skills")
    return {"subjectCode": subject.code, **queries.skills_for_subject(request.app.state.pools, subject_user_id)}
