"""改善建議、個人改善計畫、建議回饋 API（FR-301～304）。

- 讀取：個人層級，經 authorize_subject（本人／管理員），稽核。
- 寫入（計畫項目狀態、回饋）：**只有本人**；管理員不可代為標記（他不是當事人），一律 403。
- 回饋不影響個人分數；管理員只看彙總（不含備註內容）。
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from .. import auth
from ..auth import CurrentUser, require_user
from ..coach import access, audit, batch, recommend
from ..db import dict_exec

router = APIRouter()
user_router = APIRouter(prefix="/coach")
admin_router = APIRouter(prefix="/admin/coach")


class StatusBody(BaseModel):
    status: str


class FeedbackBody(BaseModel):
    rating: str
    note: str = Field(default="", max_length=500)


def _rec_json(r: dict, fb: dict | None, item: dict | None) -> dict:
    return {
        "area": r["area"], "label": recommend.AREA_LABEL[r["area"]], "phase": r["phase"], "phaseLabel": recommend.PHASE_LABEL[r["phase"]],
        "priority": r["priority"], "observation": r["observation"], "judgement": r["judgement"], "action": r["action"], "evidence": r["evidence"],
        "confidence": float(r["confidence"]), "basis": r["basis"], "generatedBy": r["generated_by"], "estimate": r["estimate"],
        "feedback": {"rating": fb["rating"], "note": fb["note"]} if fb else None,
        "planStatus": item["status"] if item else None,
    }


def _recommendations(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    subject = access.authorize_subject(request, user, subject_user_id, "subject.recommendations")
    pools = request.app.state.pools
    run_id = batch.latest_succeeded_run_id(pools)
    out = {"subjectCode": subject.code, "run": batch.get_run(pools, run_id) if run_id is not None else None, "disclaimer": recommend.DISCLAIMER_TEXT,
           "formulaVersion": recommend.REC_FORMULA_VERSION, "recommendations": [], "notEvaluated": [], "areas": recommend.AREA_LABEL}
    if run_id is None:
        return out
    with pools.write.connection() as conn:
        recs = dict_exec(
            conn,
            "SELECT * FROM coach_recommendation WHERE run_id = %s AND user_id = %s "
            "ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, confidence DESC, area",
            (run_id, subject_user_id),
        ).fetchall()
        fbs = {r["area"]: r for r in dict_exec(conn, "SELECT area, rating, note FROM coach_feedback WHERE user_id = %s", (subject_user_id,)).fetchall()}
        items = {r["area"]: r for r in dict_exec(
            conn, "SELECT i.area, i.status FROM coach_plan_item i JOIN coach_plan p ON p.id = i.plan_id WHERE p.user_id = %s", (subject_user_id,)).fetchall()}
        ne = conn.execute("SELECT not_evaluated FROM coach_profile WHERE run_id = %s AND user_id = %s", (run_id, subject_user_id)).fetchone()
    out["recommendations"] = [_rec_json(r, fbs.get(r["area"]), items.get(r["area"])) for r in recs]
    out["notEvaluated"] = ne[0] if ne else []
    return out


def _plan(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    subject = access.authorize_subject(request, user, subject_user_id, "subject.plan")
    pools = request.app.state.pools
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT i.area, i.phase, i.title, i.action, i.priority, i.status, i.active, i.completed_at FROM coach_plan_item i "
            "JOIN coach_plan p ON p.id = i.plan_id WHERE p.user_id = %s "
            "ORDER BY i.phase, CASE i.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, i.area",
            (subject_user_id,),
        ).fetchall()
    items = [{"area": r["area"], "label": recommend.AREA_LABEL.get(r["area"], r["area"]), "phase": r["phase"], "title": r["title"], "action": r["action"],
              "priority": r["priority"], "status": r["status"], "active": r["active"],
              "completedAt": r["completed_at"].isoformat() if r["completed_at"] else None} for r in rows]
    open_items = [i for i in items if i["active"] and i["status"] != "done"]
    phases = [{"phase": n, "label": recommend.PHASE_LABEL[n], "items": [i for i in items if i["phase"] == n]} for n in (1, 2, 3)]
    return {"subjectCode": subject.code, "phases": phases, "focusPhase": open_items[0]["phase"] if open_items else None,
            "progress": {"done": sum(1 for i in items if i["status"] == "done"), "total": sum(1 for i in items if i["active"] or i["status"] == "done")},
            "disclaimer": recommend.DISCLAIMER_TEXT}


@user_router.get("/me/recommendations")
def my_recs(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _recommendations(request, user, user.id)


@user_router.get("/subjects/{user_id}/recommendations")
def subject_recs(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _recommendations(request, user, user_id)


@user_router.get("/me/plan")
def my_plan(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _plan(request, user, user.id)


@user_router.get("/subjects/{user_id}/plan")
def subject_plan(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _plan(request, user, user_id)


@user_router.put("/me/plan/items/{area}")
def set_item_status(area: str, body: StatusBody, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    if body.status not in ("todo", "doing", "done"):
        raise HTTPException(status_code=400, detail="status 必須是 todo、doing 或 done")
    with request.app.state.pools.write.connection() as conn:
        row = conn.execute(
            "UPDATE coach_plan_item i SET status = %s, completed_at = CASE WHEN %s = 'done' THEN now() ELSE NULL END, updated_at = now() "
            "FROM coach_plan p WHERE p.id = i.plan_id AND p.user_id = %s AND i.area = %s RETURNING i.id",
            (body.status, body.status, user.id, area),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="找不到這個計畫項目")
    audit.record(request, user, "self.plan.update", subject_user_id=user.id, detail={"area": area, "status": body.status})
    return _plan(request, user, user.id)


@user_router.put("/me/feedback/{area}")
def set_feedback(area: str, body: FeedbackBody, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    if area not in recommend.AREAS:
        raise HTTPException(status_code=400, detail="未知的建議領域")
    if body.rating not in ("adopted", "useless", "inaccurate"):
        raise HTTPException(status_code=400, detail="rating 必須是 adopted、useless 或 inaccurate")
    pools = request.app.state.pools
    run_id = batch.latest_succeeded_run_id(pools)
    with pools.write.connection() as conn:
        exists = run_id is not None and conn.execute(
            "SELECT 1 FROM coach_recommendation WHERE run_id = %s AND user_id = %s AND area = %s", (run_id, user.id, area)
        ).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="目前沒有這項建議，無法回饋")
        conn.execute(
            "INSERT INTO coach_feedback (user_id, area, rating, note, run_id) VALUES (%s,%s,%s,%s,%s) "
            "ON CONFLICT (user_id, area) DO UPDATE SET rating = excluded.rating, note = excluded.note, run_id = excluded.run_id, updated_at = now()",
            (user.id, area, body.rating, body.note.strip(), run_id),
        )
    audit.record(request, user, "self.feedback", subject_user_id=user.id, detail={"area": area, "rating": body.rating})
    return {"ok": True, "area": area, "rating": body.rating}


@admin_router.get("/feedback-summary")
def feedback_summary(request: Request, _: CurrentUser = Depends(auth.require_admin)) -> dict:
    """回饋彙總（不含個人與備註）：各領域的採用／無用／不準確筆數與採用率。"""
    with request.app.state.pools.write.connection() as conn:
        rows = dict_exec(conn, "SELECT area, rating, count(*)::int AS n FROM coach_feedback GROUP BY area, rating").fetchall()
    by: dict[str, dict] = {a: {"adopted": 0, "useless": 0, "inaccurate": 0} for a in recommend.AREAS}
    for r in rows:
        if r["area"] in by:
            by[r["area"]][r["rating"]] = r["n"]
    areas = []
    for a, c in by.items():
        total = sum(c.values())
        areas.append({"area": a, "label": recommend.AREA_LABEL[a], **c, "total": total, "adoptionRate": round(c["adopted"] / total, 4) if total else None})
    return {"areas": areas, "note": "只顯示彙總；回饋用於改進建議，不影響任何人的分數。"}
