"""Dashboard 與報告 API（FR-401～405）。

- 個人 Dashboard／報告：本人與管理員（authorize_subject，稽核）。
- Team／Organization：**只有管理員**，且只有彙總（人數不足不顯示任何彙總值）。
- 報告是產製當下的快照；同一批次、同一對象重製，content_hash 相同。匯出：json／md／html（A4 列印友善）。
"""
from __future__ import annotations

import json
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .. import auth
from ..auth import CurrentUser, require_user
from ..coach import access, audit, reports
from ..coach.identity import subject_code, user_exists
from ..db import dict_exec

user_router = APIRouter(prefix="/coach")
admin_router = APIRouter(prefix="/admin/coach")


class ReportBody(BaseModel):
    type: str = "individual"
    user_id: int | None = Field(default=None, alias="userId")
    team_id: int | None = Field(default=None, alias="teamId")
    at: date | None = None

    model_config = {"populate_by_name": True}


def _meta_json(r: dict) -> dict:
    return {"id": r["id"], "type": r["type"], "subjectCode": r["subject_code"], "teamId": r["team_id"], "runId": r["run_id"],
            "periodFrom": r["period_from"].isoformat() if r["period_from"] else None, "periodTo": r["period_to"].isoformat() if r["period_to"] else None,
            "ruleVersion": r["rule_version"], "generatedAt": r["generated_at"].isoformat(), "generatedBy": r["generated_by"], "simulated": r["simulated"],
            "contentHash": r["content_hash"][:16]}


def _store(request: Request, actor: CurrentUser, rtype: str, content: dict, *, subject_user_id=None, team_id=None) -> dict:
    meta = content["meta"]
    secret = request.app.state.settings.secret_key
    with request.app.state.pools.write.connection() as conn:
        row = dict_exec(
            conn,
            "INSERT INTO coach_report (type, subject_user_id, subject_code, team_id, run_id, period_from, period_to, rule_version, formula_versions, generated_by, simulated, content, content_hash) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s::jsonb,%s) RETURNING *",
            (rtype, subject_user_id, subject_code(secret, subject_user_id) if subject_user_id is not None else None, team_id,
             (meta.get("run") or {}).get("id"), (meta.get("period") or {}).get("from"), (meta.get("period") or {}).get("to"), meta.get("ruleVersion"),
             json.dumps(meta["formulaVersions"]), actor.account, meta["simulated"], json.dumps(content, ensure_ascii=False, default=str), reports.content_hash(content)),
        ).fetchone()
    return row


# ---------------------------------------------------------------- 環境

@user_router.get("/env")
def coach_env(request: Request, _: CurrentUser = Depends(require_user)) -> dict:
    """前端用：資料是否為模擬／示範資料（畫面一律明確標示『模擬』，即使還沒載入任何個人資料）。"""
    return {"simulated": bool(request.app.state.settings.coach_simulated)}


# ---------------------------------------------------------------- Dashboard

def _dashboard(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    access.authorize_subject(request, user, subject_user_id, "subject.dashboard")
    content = reports.individual_content(request.app.state.pools, request.app.state.settings, subject_user_id, user.account)
    return reports.dashboard_from_report(content)


@user_router.get("/me/dashboard")
def my_dashboard(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _dashboard(request, user, user.id)


@user_router.get("/subjects/{user_id}/dashboard")
def subject_dashboard(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _dashboard(request, user, user_id)


@admin_router.get("/dashboard")
def group_dashboard(
    request: Request, scope: str = Query(pattern="^(team|organization)$"), team_id: int | None = Query(default=None, alias="teamId"),
    at: date | None = None, admin: CurrentUser = Depends(auth.require_admin),
) -> dict:
    pools, settings = request.app.state.pools, request.app.state.settings
    if scope == "team":
        if team_id is None:
            raise HTTPException(status_code=400, detail="scope=team 需要 teamId")
        content = reports.team_content(pools, settings, team_id, at, admin.account)
        if content is None:
            raise HTTPException(status_code=404, detail="找不到此團隊")
        audit.record(request, admin, "dashboard.team", detail={"teamId": team_id})
    else:
        content = reports.organization_content(pools, settings, admin.account)
        audit.record(request, admin, "dashboard.organization")
    return content


# ---------------------------------------------------------------- 報告

@user_router.post("/me/reports", status_code=201)
def create_my_report(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    content = reports.individual_content(request.app.state.pools, request.app.state.settings, user.id, user.account)
    row = _store(request, user, "individual", content, subject_user_id=user.id)
    audit.record(request, user, "report.generate", subject_user_id=user.id, detail={"reportId": row["id"], "type": "individual"})
    return _meta_json(row)


@admin_router.post("/reports", status_code=201)
def create_report(body: ReportBody, request: Request, admin: CurrentUser = Depends(auth.require_admin)) -> dict:
    pools, settings = request.app.state.pools, request.app.state.settings
    if body.type == "individual":
        if body.user_id is None or not user_exists(pools, body.user_id):
            raise HTTPException(status_code=404, detail="找不到此使用者")
        content = reports.individual_content(pools, settings, body.user_id, admin.account)
        row = _store(request, admin, "individual", content, subject_user_id=body.user_id)
        audit.record(request, admin, "report.generate", subject_user_id=body.user_id, detail={"reportId": row["id"], "type": "individual"})
    elif body.type == "team":
        if body.team_id is None:
            raise HTTPException(status_code=400, detail="team 報告需要 teamId")
        content = reports.team_content(pools, settings, body.team_id, body.at, admin.account)
        if content is None:
            raise HTTPException(status_code=404, detail="找不到此團隊")
        row = _store(request, admin, "team", content, team_id=body.team_id)
        audit.record(request, admin, "report.generate", detail={"reportId": row["id"], "type": "team", "teamId": body.team_id})
    elif body.type == "organization":
        content = reports.organization_content(pools, settings, admin.account)
        row = _store(request, admin, "organization", content)
        audit.record(request, admin, "report.generate", detail={"reportId": row["id"], "type": "organization"})
    else:
        raise HTTPException(status_code=400, detail="type 必須是 individual、team 或 organization")
    return _meta_json(row)


@user_router.get("/me/reports")
def my_reports(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    with request.app.state.pools.write.connection() as conn:
        rows = dict_exec(conn, "SELECT * FROM coach_report WHERE subject_user_id = %s ORDER BY generated_at DESC, id DESC LIMIT 100", (user.id,)).fetchall()
    return {"reports": [_meta_json(r) for r in rows]}


@admin_router.get("/reports")
def all_reports(request: Request, limit: int = Query(default=50, ge=1, le=200), _: CurrentUser = Depends(auth.require_admin)) -> dict:
    with request.app.state.pools.write.connection() as conn:
        rows = dict_exec(conn, "SELECT * FROM coach_report ORDER BY generated_at DESC, id DESC LIMIT %s", (limit,)).fetchall()
    return {"reports": [_meta_json(r) for r in rows]}


def _load(request: Request, user: CurrentUser, report_id: int, action: str) -> dict:
    with request.app.state.pools.write.connection() as conn:
        r = dict_exec(conn, "SELECT * FROM coach_report WHERE id = %s", (report_id,)).fetchone()
    # 不是自己的個人報告、也不是管理員 → 一律 404（不洩漏報告是否存在）
    if r is None or (not user.is_admin and not (r["type"] == "individual" and r["subject_user_id"] == user.id)):
        if r is not None:
            audit.record(request, user, action, allowed=False, subject_user_id=r["subject_user_id"], detail={"reportId": report_id, "reason": "not-owner-or-admin"})
        raise HTTPException(status_code=404, detail="找不到此報告")
    audit.record(request, user, action, subject_user_id=r["subject_user_id"], detail={"reportId": report_id, "type": r["type"]})
    return r


@user_router.get("/reports/{report_id}")
def get_report(report_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    r = _load(request, user, report_id, "report.view")
    return {**_meta_json(r), "formulaVersions": r["formula_versions"], "content": r["content"]}


@user_router.get("/reports/{report_id}/export")
def export_report(report_id: int, request: Request, format: str = Query(default="html", pattern="^(json|md|html)$"), user: CurrentUser = Depends(require_user)) -> Response:
    r = _load(request, user, report_id, "report.export")
    rep = {"content": r["content"]}
    name = f"coach-report-{r['type']}-{r['id']}"
    if format == "json":
        return Response(json.dumps({**_meta_json(r), "formulaVersions": r["formula_versions"], "content": r["content"]}, ensure_ascii=False, indent=2),
                        media_type="application/json; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{name}.json"', "Cache-Control": "no-store"})
    if format == "md":
        return Response(reports.to_markdown(rep), media_type="text/markdown; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{name}.md"', "Cache-Control": "no-store"})
    return Response(reports.to_html(rep), media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"})
