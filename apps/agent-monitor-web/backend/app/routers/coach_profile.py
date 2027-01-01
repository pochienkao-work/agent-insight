"""行為輪廓、協作成熟度、Agent 使用策略 API（FR-203～205）。個人層級：經 authorize_subject（本人／管理員），稽核。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_user
from ..coach import access, batch, profile, scoring
from ..db import dict_exec

router = APIRouter(prefix="/coach")


def _profile(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    subject = access.authorize_subject(request, user, subject_user_id, "subject.profile")
    pools = request.app.state.pools
    run_id = batch.latest_succeeded_run_id(pools)
    out = {"subjectCode": subject.code, "run": batch.get_run(pools, run_id) if run_id is not None else None, "disclaimer": scoring.DISCLAIMER,
           "calibration": scoring.CALIBRATION, "formulaVersion": profile.PROFILE_FORMULA_VERSION,
           "tendencies": [], "workMode": None, "maturity": None, "strategy": None}
    if run_id is None:
        return out
    with pools.write.connection() as conn:
        row = dict_exec(
            conn, "SELECT tendencies, work_mode, maturity, strategy FROM coach_profile WHERE run_id = %s AND user_id = %s", (run_id, subject_user_id)
        ).fetchone()
    if row:
        out.update(tendencies=row["tendencies"], workMode=row["work_mode"], maturity=row["maturity"], strategy=row["strategy"])
    return out


@router.get("/me/profile")
def my_profile(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _profile(request, user, user.id)


@router.get("/subjects/{user_id}/profile")
def subject_profile(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _profile(request, user, user_id)
