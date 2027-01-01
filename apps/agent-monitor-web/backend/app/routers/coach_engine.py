"""Agent Coaching 管理者 API（引擎設定）：規則集版本與偵測模式、LLM 設定與呼叫稽核、證據彙總。全部需要 require_admin。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from .. import auth
from ..auth import CurrentUser
from ..coach import audit, batch, rulesets
from ..coach import llm as coach_llm
from ..db import dict_exec

router = APIRouter(prefix="/admin/coach")


def _admin(user: CurrentUser = Depends(auth.require_admin)) -> CurrentUser:
    return user


# ---------------------------------------------------------------- 規則集版本與偵測模式（FR-102）

class RuleSetBody(BaseModel):
    base_id: int | None = Field(default=None, alias="baseId")
    name: str = Field(default="", max_length=100)
    modes: dict[str, str] = Field(default_factory=dict)
    params: dict = Field(default_factory=dict)

    model_config = {"populate_by_name": True}


@router.get("/rule-sets/{rule_set_id}")
def rule_set_detail(rule_set_id: int, request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    try:
        return rulesets.detail(request.app.state.pools, rule_set_id)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


@router.post("/rule-sets", status_code=201)
def create_rule_set(body: RuleSetBody, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    """新增規則集版本（不啟用）。已存在的版本內容不可變；要改偵測模式或門檻請新增版本，再啟用。"""
    pools = request.app.state.pools
    try:
        new_id = rulesets.create_version(pools, base_id=body.base_id, name=body.name, modes=body.modes, params_patch=body.params, created_by=admin.account)
    except rulesets.RuleSetError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    audit.record(request, admin, "ruleset.create", detail={"ruleSetId": new_id, "modes": body.modes, "params": body.params})
    return rulesets.detail(pools, new_id)


@router.post("/rule-sets/{rule_set_id}/activate")
def activate_rule_set(rule_set_id: int, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    pools = request.app.state.pools
    try:
        rulesets.activate(pools, rule_set_id)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    audit.record(request, admin, "ruleset.activate", detail={"ruleSetId": rule_set_id})
    return rulesets.detail(pools, rule_set_id)


# ---------------------------------------------------------------- LLM 設定與呼叫稽核（FR-103、D22、Q10）

class LLMBody(BaseModel):
    enabled: bool = False
    allow_cloud: bool = Field(default=False, alias="allowCloud")
    purposes: dict[str, str] = Field(default_factory=dict)
    tiers: dict[str, dict] = Field(default_factory=dict)

    model_config = {"populate_by_name": True}


def _llm_view(request: Request) -> dict:
    pools = request.app.state.pools
    cfg = coach_llm.load_config(pools)
    with pools.write.connection() as conn:
        s = dict_exec(
            conn,
            "SELECT count(*)::int AS calls, count(*) FILTER (WHERE status = 'error')::int AS errors, "
            "count(*) FILTER (WHERE status = 'invalid')::int AS invalid, "
            "coalesce(sum(tokens_in), 0)::bigint AS tin, coalesce(sum(tokens_out), 0)::bigint AS tout "
            "FROM coach_llm_call WHERE created_at > now() - interval '24 hours'",
        ).fetchone()
        cached = conn.execute("SELECT count(*) FROM coach_llm_call WHERE status = 'ok'").fetchone()[0]
    return {
        **cfg.public(),
        "availability": {p: cfg.usable_tier(p) is not None for p in coach_llm.PURPOSES},
        "last24h": {"calls": s["calls"], "errors": s["errors"], "invalid": s["invalid"], "tokensIn": s["tin"], "tokensOut": s["tout"]},
        "cachedResults": cached,
    }


@router.get("/llm")
def get_llm(request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    return _llm_view(request)


@router.put("/llm")
def put_llm(body: LLMBody, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    pools = request.app.state.pools
    before = coach_llm.load_config(pools)
    try:
        after = coach_llm.save_config(
            pools, {"enabled": body.enabled, "allow_cloud": body.allow_cloud, "purposes": body.purposes, "tiers": body.tiers}, admin.account
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    audit.record(
        request, admin, "llm.update",
        detail={"enabled": {"from": before.enabled, "to": after.enabled}, "allowCloud": {"from": before.allow_cloud, "to": after.allow_cloud},
                "purposes": after.purposes, "models": {t: after.tiers[t]["model"] for t in after.tiers}},
    )
    return _llm_view(request)


@router.get("/llm/calls")
def llm_calls(request: Request, limit: int = Query(default=50, ge=1, le=200), _: CurrentUser = Depends(_admin)) -> list[dict]:
    """LLM 呼叫稽核：只有用途、模型、狀態、用量與耗時，不含輸入內容與輸出內容。"""
    with request.app.state.pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT id, run_id, purpose, tier, provider, model, prompt_version, status, error, tokens_in, tokens_out, latency_ms, created_at "
            "FROM coach_llm_call ORDER BY id DESC LIMIT %s",
            (limit,),
        ).fetchall()
    return [
        {"id": r["id"], "runId": r["run_id"], "purpose": r["purpose"], "tier": r["tier"], "provider": r["provider"], "model": r["model"],
         "promptVersion": r["prompt_version"], "status": r["status"], "error": r["error"], "tokensIn": r["tokens_in"],
         "tokensOut": r["tokens_out"], "latencyMs": r["latency_ms"], "at": r["created_at"].isoformat()}
        for r in rows
    ]


@router.get("/evidence-summary")
def evidence_summary(request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    """最新成功批次的證據彙總（跨使用者、不含個人資料）：各行為／偵測方式的筆數與平均信心，及任務分類分布。"""
    pools = request.app.state.pools
    run_id = batch.latest_succeeded_run_id(pools)
    if run_id is None:
        return {"run": None, "behaviors": [], "categories": []}
    with pools.write.connection() as conn:
        beh = dict_exec(
            conn,
            "SELECT behavior, detector, count(*)::int AS n, round(avg(confidence)::numeric, 3)::float AS avg_conf "
            "FROM coach_evidence WHERE run_id = %s GROUP BY behavior, detector ORDER BY behavior, detector",
            (run_id,),
        ).fetchall()
        cat = dict_exec(
            conn,
            "SELECT coalesce(task_category, '未分類') AS category, count(*)::int AS n FROM coach_task WHERE run_id = %s GROUP BY 1 ORDER BY 2 DESC, 1",
            (run_id,),
        ).fetchall()
    return {
        "run": batch.get_run(pools, run_id),
        "behaviors": [{"behavior": r["behavior"], "detector": r["detector"], "count": r["n"], "avgConfidence": r["avg_conf"]} for r in beh],
        "categories": [{"category": r["category"], "count": r["n"]} for r in cat],
    }
