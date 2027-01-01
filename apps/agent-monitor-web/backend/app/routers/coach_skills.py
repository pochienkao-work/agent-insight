"""Skill Intelligence API（FR-601～605）。

- 推薦／Roadmap 的讀取：個人層級，經 authorize_subject（本人／管理員，稽核）。
- 草稿的產生、檢視、修改、核准、拒絕、下載：**只有本人**（草稿含個人化內容，管理員不可代為核准）。
- **不自動部署**：核准後只提供下載／複製；沒有任何寫入 Agent 環境的功能。
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .. import auth
from ..auth import CurrentUser, require_user
from ..coach import access, audit, batch, recommend, skills
from ..coach.llm import Gateway
from ..coach.skillscan import MAX_CHARS, scan
from ..db import dict_exec

user_router = APIRouter(prefix="/coach")
admin_router = APIRouter(prefix="/admin/coach")


class ContentBody(BaseModel):
    content: str = Field(max_length=MAX_CHARS + 1000)


def _draft_json(r: dict, with_content: bool = True) -> dict:
    d = {"id": r["id"], "skillKey": r["skill_key"], "name": r["name"], "version": r["version"], "status": r["status"], "generatedBy": r["generated_by"],
         "scan": r["scan"], "edited": r["content"] != r["original_content"], "createdAt": r["created_at"].isoformat(), "updatedAt": r["updated_at"].isoformat(),
         "reviewedAt": r["reviewed_at"].isoformat() if r["reviewed_at"] else None}
    if with_content:
        d["content"] = r["content"]
        d["originalContent"] = r["original_content"]
    return d


def _latest_drafts(conn, user_id: int) -> dict[str, dict]:
    rows = dict_exec(conn, "SELECT DISTINCT ON (skill_key) id, skill_key, version, status FROM coach_skill_draft WHERE user_id = %s ORDER BY skill_key, version DESC", (user_id,)).fetchall()
    return {r["skill_key"]: r for r in rows}


def _roadmap(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    subject = access.authorize_subject(request, user, subject_user_id, "subject.skill_roadmap")
    pools = request.app.state.pools
    run_id = batch.latest_succeeded_run_id(pools)
    out = {"subjectCode": subject.code, "run": batch.get_run(pools, run_id) if run_id is not None else None, "disclaimer": recommend.DISCLAIMER_TEXT,
           "formulaVersion": skills.SKILL_FORMULA_VERSION, "roadmap": [], "catalog": skills.catalog_json(),
           "notice": "第一版只產生 Skill 草稿：核准後僅提供下載／複製，系統不會寫入任何 Agent 的 skills 目錄。"}
    if run_id is None:
        return out
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn, "SELECT skill_key, rank, priority, reason, area, evidence, confidence, basis FROM coach_skill_recommendation WHERE run_id = %s AND user_id = %s ORDER BY rank",
            (run_id, subject_user_id),
        ).fetchall()
        drafts = _latest_drafts(conn, subject_user_id)
    for r in rows:
        sd = skills.CATALOG_BY_KEY[r["skill_key"]]
        d = drafts.get(r["skill_key"])
        out["roadmap"].append({
            "rank": r["rank"], "skillKey": r["skill_key"], "name": sd.name, "summary": sd.summary, "priority": r["priority"], "reason": r["reason"],
            "area": r["area"], "areaLabel": recommend.AREA_LABEL.get(r["area"]) if r["area"] else None, "evidence": r["evidence"], "confidence": float(r["confidence"]),
            "basis": r["basis"], "draft": {"id": d["id"], "version": d["version"], "status": d["status"]} if d else None,
        })
    return out


@user_router.get("/me/skills/roadmap")
def my_roadmap(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _roadmap(request, user, user.id)


@user_router.get("/subjects/{user_id}/skills/roadmap")
def subject_roadmap(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _roadmap(request, user, user_id)


def _own_draft(conn, user: CurrentUser, draft_id: int) -> dict:
    r = dict_exec(conn, "SELECT * FROM coach_skill_draft WHERE id = %s AND user_id = %s", (draft_id, user.id)).fetchone()
    if r is None:
        raise HTTPException(status_code=404, detail="找不到這份草稿")
    return r


@user_router.post("/me/skills/{skill_key}/draft", status_code=201)
def create_draft(skill_key: str, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    if skill_key not in skills.CATALOG_BY_KEY:
        raise HTTPException(status_code=404, detail="沒有這個 Skill")
    pools = request.app.state.pools
    run_id = batch.latest_succeeded_run_id(pools)
    with pools.write.connection() as conn:
        rec = dict_exec(
            conn, "SELECT reason, area, evidence FROM coach_skill_recommendation WHERE run_id = %s AND user_id = %s AND skill_key = %s", (run_id, user.id, skill_key)
        ).fetchone() if run_id is not None else None
        if rec is None:
            raise HTTPException(status_code=404, detail="目前沒有針對你的這項 Skill 推薦，不產生草稿（無證據不產出）")
        open_ = conn.execute("SELECT 1 FROM coach_skill_draft WHERE user_id = %s AND skill_key = %s AND status IN ('draft', 'modified')", (user.id, skill_key)).fetchone()
        if open_:
            raise HTTPException(status_code=409, detail="這個 Skill 已有待審核的草稿，請先核准或拒絕")
        version = conn.execute("SELECT coalesce(max(version), 0) + 1 FROM coach_skill_draft WHERE user_id = %s AND skill_key = %s", (user.id, skill_key)).fetchone()[0]
    gw = Gateway(pools, client_factory=batch.LLM_CLIENT_FACTORY)
    content, by, call_id, pv = skills.generate(skill_key, [rec["reason"]], gw)
    result = scan(content, skill_key)
    if not result["passed"]:   # 範本理論上不會失敗；若失敗（例如觀察事實含不該出現的字樣）就不入庫，避免產生有問題的草稿
        raise HTTPException(status_code=500, detail="產生的草稿未通過安全掃描，已捨棄")
    with pools.write.connection() as conn:
        row = dict_exec(
            conn,
            "INSERT INTO coach_skill_draft (user_id, skill_key, version, name, content, original_content, content_hash, generated_by, llm_call_id, prompt_version, scan, source_run_id) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s) RETURNING *",
            (user.id, skill_key, version, skills.CATALOG_BY_KEY[skill_key].name, content, content, skills.content_hash(content), by, call_id, pv,
             __import__("json").dumps(result, ensure_ascii=False), run_id),
        ).fetchone()
    audit.record(request, user, "skill.draft.generate", subject_user_id=user.id, detail={"skill": skill_key, "version": version, "by": by})
    return _draft_json(row)


@user_router.get("/me/skill-drafts")
def my_drafts(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    with request.app.state.pools.write.connection() as conn:
        rows = dict_exec(conn, "SELECT * FROM coach_skill_draft WHERE user_id = %s ORDER BY created_at DESC, id DESC", (user.id,)).fetchall()
    return {"drafts": [_draft_json(r, with_content=False) for r in rows]}


@user_router.get("/me/skill-drafts/{draft_id}")
def get_draft(draft_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    with request.app.state.pools.write.connection() as conn:
        return _draft_json(_own_draft(conn, user, draft_id))


@user_router.put("/me/skill-drafts/{draft_id}")
def edit_draft(draft_id: int, body: ContentBody, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    with request.app.state.pools.write.connection() as conn:
        d = _own_draft(conn, user, draft_id)
        if d["status"] not in ("draft", "modified"):
            raise HTTPException(status_code=409, detail="已核准或已拒絕的草稿不可再修改；請重新產生新版本")
        content = body.content.replace("\r\n", "\n")
        result = scan(content, d["skill_key"])
        status = "draft" if content == d["original_content"] else "modified"
        row = dict_exec(
            conn,
            "UPDATE coach_skill_draft SET content = %s, content_hash = %s, scan = %s::jsonb, status = %s, updated_at = now() WHERE id = %s RETURNING *",
            (content, skills.content_hash(content), __import__("json").dumps(result, ensure_ascii=False), status, draft_id),
        ).fetchone()
    audit.record(request, user, "skill.draft.edit", subject_user_id=user.id, detail={"draftId": draft_id, "passed": result["passed"]})
    return _draft_json(row)


@user_router.post("/me/skill-drafts/{draft_id}/approve")
def approve_draft(draft_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    with request.app.state.pools.write.connection() as conn:
        d = _own_draft(conn, user, draft_id)
        if d["status"] not in ("draft", "modified"):
            raise HTTPException(status_code=409, detail="這份草稿已經審核過了")
        result = scan(d["content"], d["skill_key"])           # 核准前一律重新掃描，不信任儲存的結果
        if not result["passed"]:
            conn.execute("UPDATE coach_skill_draft SET scan = %s::jsonb WHERE id = %s", (__import__("json").dumps(result, ensure_ascii=False), draft_id))
            raise HTTPException(status_code=400, detail="草稿未通過安全掃描，不能核准：" + "；".join(f["message"] for f in result["findings"] if f["severity"] == "block")[:300])
        row = dict_exec(
            conn, "UPDATE coach_skill_draft SET status = 'approved', scan = %s::jsonb, reviewed_at = now(), updated_at = now() WHERE id = %s RETURNING *",
            (__import__("json").dumps(result, ensure_ascii=False), draft_id),
        ).fetchone()
    audit.record(request, user, "skill.draft.approve", subject_user_id=user.id, detail={"draftId": draft_id, "skill": d["skill_key"], "hash": d["content_hash"][:12]})
    return _draft_json(row)


@user_router.post("/me/skill-drafts/{draft_id}/reject")
def reject_draft(draft_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    with request.app.state.pools.write.connection() as conn:
        d = _own_draft(conn, user, draft_id)
        if d["status"] not in ("draft", "modified"):
            raise HTTPException(status_code=409, detail="這份草稿已經審核過了")
        row = dict_exec(conn, "UPDATE coach_skill_draft SET status = 'rejected', reviewed_at = now(), updated_at = now() WHERE id = %s RETURNING *", (draft_id,)).fetchone()
    audit.record(request, user, "skill.draft.reject", subject_user_id=user.id, detail={"draftId": draft_id, "skill": d["skill_key"]})
    return _draft_json(row)


@user_router.get("/me/skill-drafts/{draft_id}/download")
def download_draft(draft_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> Response:
    with request.app.state.pools.write.connection() as conn:
        d = _own_draft(conn, user, draft_id)
    if d["status"] != "approved":
        raise HTTPException(status_code=409, detail="只有已核准的草稿可以下載")
    if skills.content_hash(d["content"]) != d["content_hash"]:
        raise HTTPException(status_code=500, detail="草稿完整性檢查失敗（內容與核准時不一致），已拒絕下載")
    audit.record(request, user, "skill.draft.download", subject_user_id=user.id, detail={"draftId": draft_id, "skill": d["skill_key"]})
    return Response(d["content"], media_type="text/markdown; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{d["skill_key"]}-SKILL.md"', "X-Skill-Key": d["skill_key"], "Cache-Control": "no-store"})


@user_router.get("/me/skills/effectiveness")
def effectiveness(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    """已核准 Skill 的使用概況（FR-605，C 級）：並列『被呼叫次數』與相關行為比率，**不以次數當能力**；前後比較要等月度快照。"""
    pools = request.app.state.pools
    run_id = batch.latest_succeeded_run_id(pools)
    with pools.write.connection() as conn:
        drafts = dict_exec(conn, "SELECT skill_key, version, reviewed_at FROM coach_skill_draft WHERE user_id = %s AND status = 'approved' ORDER BY reviewed_at", (user.id,)).fetchall()
        stats = dict_exec(conn, "SELECT skill_name, source, called_calls, mentioned_msgs FROM coach_skill_stat WHERE run_id = %s AND user_id = %s", (run_id, user.id)).fetchall() if run_id else []
        comps = {}
        if run_id:
            row = dict_exec(conn, "SELECT dimension, components FROM coach_score WHERE run_id = %s AND user_id = %s", (run_id, user.id)).fetchall()
            for r in row:
                for c in (r["components"] or []):
                    if isinstance(c, dict) and "behavior" in c:
                        comps[c["behavior"]] = c
    related = {"task-planning": "task_planning", "qa-reviewer": "result_verification", "requirement-analysis": "requirement_refinement",
               "technical-evaluation": "decision_making", "agent-orchestration": "delegation", "debugging-assistant": None, "documentation": None}
    items = []
    for d in drafts:
        sd = skills.CATALOG_BY_KEY[d["skill_key"]]
        called = sum(s["called_calls"] for s in stats if any(t in s["skill_name"].lower() for t in sd.name_tokens))
        beh = related.get(d["skill_key"])
        c = comps.get(beh) if beh else None
        items.append({"skillKey": d["skill_key"], "name": sd.name, "approvedAt": d["reviewed_at"].isoformat(), "calledNow": called,
                      "relatedBehavior": beh, "relatedRate": c["rate"] if c and c.get("usedInScore") else None})
    return {"items": items, "note": "僅並列目前被呼叫次數與相關行為比率，不以次數當作能力；前後比較需要月度快照（成長趨勢功能）。次數對非 Claude 來源為讀取 SKILL.md 的推估。"}


@admin_router.get("/skill-summary")
def skill_summary(request: Request, _: CurrentUser = Depends(auth.require_admin)) -> dict:
    """管理員只看彙總（不含內容與個人）：各 Skill 的草稿狀態數量與掃描結果。"""
    with request.app.state.pools.write.connection() as conn:
        rows = dict_exec(conn, "SELECT skill_key, status, count(*)::int AS n, count(*) FILTER (WHERE (scan ->> 'passed') = 'false')::int AS blocked FROM coach_skill_draft GROUP BY skill_key, status").fetchall()
    by: dict[str, dict] = {s.key: {"skillKey": s.key, "name": s.name, "draft": 0, "modified": 0, "approved": 0, "rejected": 0, "blocked": 0} for s in skills.CATALOG}
    for r in rows:
        by[r["skill_key"]][r["status"]] += r["n"]
        by[r["skill_key"]]["blocked"] += r["blocked"]
    return {"skills": list(by.values()), "note": "只顯示彙總；草稿內容屬於個人，管理員不可檢視或代為核准。"}
