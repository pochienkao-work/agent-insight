"""協作總覽 AI 分析 API（規格 coach-ai-analysis-20261111）。

- 管理端（require_admin）：設定（層級、隨批次、獨立排程）、手動觸發（全員／指定使用者／團隊）、執行紀錄。
- 使用者端：本人與管理員可讀分析意見（authorize_subject；管理員查看他人會寫存取紀錄，D15）。
回應只含 subjectCode，不含姓名或帳號。
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from .. import auth
from ..auth import CurrentUser, require_user
from ..coach import access, ai_analysis, audit, batch, scoring
from ..coach.identity import subject_code
from ..coach.llm.config import load_config

user_router = APIRouter(prefix="/coach")
admin_router = APIRouter(prefix="/admin/coach")

NOTICE = "以下為 AI 依協作總覽當時內容產生的改善建議，僅供參考；分數尚未校準，不得單獨作為考核依據。"


def _admin(user: CurrentUser = Depends(auth.require_admin)) -> CurrentUser:
    return user


class IndependentBody(BaseModel):
    enabled: bool
    hour: int = Field(ge=0, le=23)


class SettingsBody(BaseModel):
    tier: str | None = None
    with_batch: bool = Field(alias="withBatch")
    independent: IndependentBody

    model_config = {"populate_by_name": True}


class RunBody(BaseModel):
    mode: str
    user_ids: list[int] | None = Field(default=None, alias="userIds")
    team_id: int | None = Field(default=None, alias="teamId")

    model_config = {"populate_by_name": True}


def _llm_state(pools) -> dict:
    cfg = load_config(pools)
    tier = cfg.tier_for(ai_analysis.PURPOSE)
    usable = cfg.usable_tier(ai_analysis.PURPOSE) is not None
    if usable:
        message = None
    elif not cfg.enabled:
        message = "LLM 尚未啟用：請先到 LLM 管理頁啟用並填寫連線與模型"
    elif tier == "cloud" and not cfg.allow_cloud:
        message = "已選擇雲端，但尚未在 LLM 管理頁開啟 allow_cloud，目前無法執行"
    else:
        message = f"{'雲端' if tier == 'cloud' else '本機／內網'}的 base_url 或模型尚未設定完整，請到 LLM 管理頁補齊"
    return {"enabled": cfg.enabled, "allowCloud": cfg.allow_cloud, "tier": tier, "usable": usable, "message": message}


def _view(request: Request) -> dict:
    pools = request.app.state.pools
    settings = ai_analysis.get_settings(pools)
    sched = batch.get_schedule(pools)
    llm = _llm_state(pools)
    return {
        "settings": {"tier": llm["tier"], "withBatch": settings["withBatch"], "independent": settings["independent"]},
        "batchSchedule": {"enabled": sched["enabled"], "hour": sched["hour"], "timezone": request.app.state.settings.default_timezone},
        "warnings": ai_analysis.compute_warnings(sched, settings),
        "llm": llm,
        "running": ai_analysis.running_run(pools),
        "runs": ai_analysis.list_runs(pools, 20),
    }


@admin_router.get("/ai-analysis")
def get_ai_analysis(request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    return _view(request)


@admin_router.put("/ai-analysis")
def put_ai_analysis(body: SettingsBody, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    pools = request.app.state.pools
    try:
        if body.tier is not None:
            ai_analysis.set_tier(pools, body.tier, admin.account)
        ai_analysis.set_settings(pools, body.with_batch, body.independent.enabled, body.independent.hour, admin.account)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    audit.record(request, admin, "ai_analysis.settings",
                 detail={"tier": body.tier, "withBatch": body.with_batch, "independent": body.independent.model_dump()})
    return _view(request)


@admin_router.post("/ai-analysis/runs", status_code=202)
def post_ai_analysis_run(body: RunBody, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    pools, settings = request.app.state.pools, request.app.state.settings
    try:
        run = ai_analysis.trigger_manual(pools, settings, admin.account, mode=body.mode, user_ids=body.user_ids, team_id=body.team_id)
    except ai_analysis.LLMUnavailable as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except batch.RunInProgress as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except batch.NotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    audit.record(request, admin, "ai_analysis.run", detail={"runId": run["id"], "mode": body.mode, "total": run["total"]})
    return run


@admin_router.get("/ai-analysis/runs")
def list_ai_analysis_runs(request: Request, limit: int = Query(default=20, ge=1, le=200), _: CurrentUser = Depends(_admin)) -> list[dict]:
    return ai_analysis.list_runs(request.app.state.pools, limit)


@admin_router.get("/ai-analysis/runs/{run_id}/failures")
def ai_analysis_run_failures(run_id: int, request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    try:
        return ai_analysis.run_failures(request.app.state.pools, run_id)
    except batch.NotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


def _subject_view(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    access.authorize_subject(request, user, subject_user_id, "subject.ai_analysis")
    out = ai_analysis.latest_for_user(request.app.state.pools, subject_user_id)
    return {"subjectCode": subject_code(request.app.state.settings.secret_key, subject_user_id), "notice": NOTICE,
            "calibration": scoring.CALIBRATION, **out}


@user_router.get("/me/ai-analysis")
def my_ai_analysis(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _subject_view(request, user, user.id)


@user_router.get("/subjects/{user_id}/ai-analysis")
def subject_ai_analysis(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _subject_view(request, user, user_id)
