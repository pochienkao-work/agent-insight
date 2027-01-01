"""Evidence Explorer API（FR-105）。授權一律經 authorize_subject（本人／管理員）；列表與跳轉來源都會寫稽核。"""
from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Request

from ..auth import CurrentUser, require_user
from ..coach import access, explorer, feasibility

router = APIRouter(prefix="/coach")


def _list(
    request: Request, user: CurrentUser, subject_user_id: int, *, behavior, source, detector, min_confidence, ts_from, ts_to, limit, offset
) -> dict:
    if behavior is not None and behavior not in feasibility.BEHAVIOR_KEYS:
        raise HTTPException(status_code=400, detail="未知的行為")
    if detector is not None and detector not in ("rule", "rule+llm", "llm"):
        raise HTTPException(status_code=400, detail="未知的偵測方式")
    if ts_from and ts_to and ts_to <= ts_from:
        raise HTTPException(status_code=400, detail="結束時間必須晚於開始時間")
    subject = access.authorize_subject(
        request, user, subject_user_id, "subject.evidence",
        detail={"behavior": behavior, "source": source, "detector": detector, "minConfidence": min_confidence, "limit": limit, "offset": offset},
    )
    data = explorer.list_evidence(
        request.app.state.pools, subject_user_id, behavior=behavior, source=source, detector=detector,
        min_confidence=min_confidence, ts_from=ts_from, ts_to=ts_to, limit=limit, offset=offset,
    )
    return {"subjectCode": subject.code, **data}


def _source(request: Request, user: CurrentUser, subject_user_id: int, evidence_id: int) -> dict:
    subject = access.authorize_subject(request, user, subject_user_id, "subject.evidence.source", detail={"evidenceId": evidence_id})
    try:
        data = explorer.evidence_source(request.app.state.pools, subject_user_id, evidence_id)
    except explorer.SourceNotFound as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    return {"subjectCode": subject.code, **data}


def _filters(
    behavior: str | None = Query(default=None, max_length=64),
    source: str | None = Query(default=None, max_length=40),
    detector: str | None = Query(default=None, max_length=16),
    min_confidence: float | None = Query(default=None, ge=0, le=1, alias="minConfidence"),
    ts_from: datetime | None = Query(default=None, alias="from"),
    ts_to: datetime | None = Query(default=None, alias="to"),
    limit: int = Query(default=50, ge=1, le=explorer.MAX_PAGE),
    offset: int = Query(default=0, ge=0),
) -> dict:
    return dict(behavior=behavior, source=source, detector=detector, min_confidence=min_confidence, ts_from=ts_from, ts_to=ts_to, limit=limit, offset=offset)


@router.get("/me/evidence")
def my_evidence(request: Request, f: dict = Depends(_filters), user: CurrentUser = Depends(require_user)) -> dict:
    return _list(request, user, user.id, **f)


@router.get("/subjects/{user_id}/evidence")
def subject_evidence(user_id: int, request: Request, f: dict = Depends(_filters), user: CurrentUser = Depends(require_user)) -> dict:
    return _list(request, user, user_id, **f)


@router.get("/me/evidence/{evidence_id}/source")
def my_evidence_source(evidence_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _source(request, user, user.id, evidence_id)


@router.get("/subjects/{user_id}/evidence/{evidence_id}/source")
def subject_evidence_source(user_id: int, evidence_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _source(request, user, user_id, evidence_id)
