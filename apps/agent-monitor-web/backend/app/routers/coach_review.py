"""人工抽樣審閱（PoC 與偵測層級校準，step-007）。全部需要管理員。

- 抽樣是確定性的（同一 seed 同一批次得到同一組），並排除已審閱過的來源參照。
- 審閱結果以『來源參照』保存（不引用 coach_evidence.id），批次被取代後仍然有效。
- 只能衡量**精確度**（被判為出現的是否真的出現）；**召回率無法由抽樣證據得知**（沒被抓到的看不到）。
- 建議只是提示，不會自動改變偵測層級；要改請到「規則與 LLM 管理」新增規則集版本。
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from .. import auth
from ..auth import CurrentUser
from ..coach import audit, batch, feasibility
from ..coach.identity import subject_code
from ..db import dict_exec

router = APIRouter(prefix="/admin/coach/review")

MIN_REVIEWED = 10          # 每個（行為, 偵測方式）至少審閱幾筆才算有統計意義
LOWER_TIER_PRECISION = 0.9  # 精確度達此值且樣本足夠 → 提示可降層
UPPER_TIER_PRECISION = 0.6  # 精確度低於此值 → 提示規則不可靠，建議升層或調整
_LABEL = {b.key: b.label for b in feasibility.BEHAVIORS}


def _admin(user: CurrentUser = Depends(auth.require_admin)) -> CurrentUser:
    return user


class ReviewBody(BaseModel):
    evidence_id: int
    verdict: str
    note: str = ""

    model_config = {"populate_by_name": True, "alias_generator": lambda s: "evidenceId" if s == "evidence_id" else s}


def _latest(request: Request):
    pools = request.app.state.pools
    run_id = batch.latest_succeeded_run_id(pools)
    return pools, run_id


@router.get("/sample")
def sample(
    request: Request,
    behavior: str | None = Query(default=None, max_length=64),
    detector: str | None = Query(default=None, max_length=16),
    rule_key: str | None = Query(default=None, alias="ruleKey", max_length=64),
    n: int = Query(default=10, ge=1, le=100),
    seed: int = Query(default=1, ge=0, le=1_000_000),
    _: CurrentUser = Depends(_admin),
) -> dict:
    if behavior is not None and behavior not in feasibility.BEHAVIOR_KEYS:
        raise HTTPException(status_code=400, detail="未知的行為")
    pools, run_id = _latest(request)
    if run_id is None:
        return {"run": None, "items": [], "remaining": 0}
    secret = request.app.state.settings.secret_key
    with pools.write.connection() as conn:
        rule_version = conn.execute("SELECT s.version FROM coach_run r JOIN coach_rule_set s ON s.id = r.rule_set_id WHERE r.id = %s", (run_id,)).fetchone()[0]
        params = {"run": run_id, "b": behavior, "d": detector, "k": rule_key, "seed": str(seed), "n": n, "ver": rule_version}
        where = (
            "e.run_id = %(run)s AND (%(b)s::text IS NULL OR e.behavior = %(b)s) AND (%(d)s::text IS NULL OR e.detector = %(d)s) "
            "AND (%(k)s::text IS NULL OR e.rule_key = %(k)s) "
            "AND NOT EXISTS (SELECT 1 FROM coach_review v WHERE v.session_id = e.session_id AND v.behavior = e.behavior AND v.detector = e.detector "
            "  AND coalesce(v.rule_key, '') = coalesce(e.rule_key, '') AND coalesce(v.message_id, -1) = coalesce(e.message_id, -1) "
            "  AND coalesce(v.tool_use_id, '') = coalesce(e.tool_use_id, '') AND v.rule_set_version = %(ver)s)"
        )
        remaining = conn.execute(f"SELECT count(*) FROM coach_evidence e WHERE {where}", params).fetchone()[0]
        rows = dict_exec(
            conn,
            f"SELECT e.id, e.user_id, e.source, e.behavior, e.observation, e.confidence, e.detector, e.rule_key, e.message_id, e.tool_use_id "
            f"FROM coach_evidence e WHERE {where} ORDER BY md5(e.id::text || %(seed)s), e.id LIMIT %(n)s",
            params,
        ).fetchall()
    return {
        "run": batch.get_run(pools, run_id), "remaining": remaining,
        "items": [
            {"evidenceId": r["id"], "userId": r["user_id"], "subjectCode": subject_code(secret, r["user_id"]), "source": r["source"],
             "behavior": r["behavior"], "label": _LABEL.get(r["behavior"], r["behavior"]), "observation": r["observation"],
             "confidence": float(r["confidence"]), "detector": r["detector"], "ruleKey": r["rule_key"],
             "hasMessage": r["message_id"] is not None, "hasTool": r["tool_use_id"] is not None}
            for r in rows
        ],
    }


@router.post("", status_code=201)
def review(body: ReviewBody, request: Request, admin: CurrentUser = Depends(_admin)) -> dict:
    if body.verdict not in ("correct", "incorrect", "unclear"):
        raise HTTPException(status_code=400, detail="verdict 必須是 correct、incorrect 或 unclear")
    if len(body.note) > 500:
        raise HTTPException(status_code=400, detail="備註長度上限 500")
    pools, run_id = _latest(request)
    if run_id is None:
        raise HTTPException(status_code=404, detail="尚無分析批次")
    with pools.write.connection() as conn:
        e = dict_exec(
            conn,
            "SELECT e.*, s.version AS rule_version FROM coach_evidence e JOIN coach_run r ON r.id = e.run_id JOIN coach_rule_set s ON s.id = r.rule_set_id "
            "WHERE e.id = %s AND e.run_id = %s",
            (body.evidence_id, run_id),
        ).fetchone()
        if e is None:
            raise HTTPException(status_code=404, detail="找不到此證據（只能審閱最新批次的證據）")
        conn.execute(
            "INSERT INTO coach_review (reviewer, rule_set_version, user_id, source, session_id, behavior, detector, rule_key, message_id, tool_use_id, confidence, verdict, note) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) "
            "ON CONFLICT (session_id, behavior, coalesce(rule_key, ''), coalesce(message_id, -1), coalesce(tool_use_id, ''), detector, rule_set_version) "
            "DO UPDATE SET verdict = excluded.verdict, note = excluded.note, reviewer = excluded.reviewer, reviewed_at = now(), confidence = excluded.confidence",
            (admin.account, e["rule_version"], e["user_id"], e["source"], e["session_id"], e["behavior"], e["detector"], e["rule_key"],
             e["message_id"], e["tool_use_id"], e["confidence"], body.verdict, body.note.strip()),
        )
    # 審閱的是他人的對話內容 → 稽核（含對象代號與判定，不含內容）
    audit.record(request, admin, "review.submit", subject_user_id=e["user_id"], detail={"evidenceId": body.evidence_id, "behavior": e["behavior"], "verdict": body.verdict})
    return {"ok": True}


@router.get("/summary")
def summary(request: Request, _: CurrentUser = Depends(_admin)) -> dict:
    pools, run_id = _latest(request)
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT behavior, detector, coalesce(rule_key, '') AS rule_key, count(*)::int AS n, "
            "count(*) FILTER (WHERE verdict = 'correct')::int AS correct, count(*) FILTER (WHERE verdict = 'incorrect')::int AS incorrect, "
            "count(*) FILTER (WHERE verdict = 'unclear')::int AS unclear "
            "FROM coach_review GROUP BY behavior, detector, coalesce(rule_key, '') ORDER BY behavior, detector, 3",
            (),
        ).fetchall()
        total_ev = {}
        if run_id is not None:
            total_ev = {(r["behavior"], r["detector"]): r["n"] for r in dict_exec(
                conn, "SELECT behavior, detector, count(*)::int AS n FROM coach_evidence WHERE run_id = %s GROUP BY behavior, detector", (run_id,)).fetchall()}
    by_group: dict[tuple[str, str], dict] = {}
    for r in rows:
        g = by_group.setdefault((r["behavior"], r["detector"]), {"n": 0, "correct": 0, "incorrect": 0, "unclear": 0, "rules": []})
        for k in ("n", "correct", "incorrect", "unclear"):
            g[k] += r[k]
        g["rules"].append({"ruleKey": r["rule_key"] or None, "reviewed": r["n"], "correct": r["correct"], "incorrect": r["incorrect"], "unclear": r["unclear"],
                           "precision": _prec(r["correct"], r["incorrect"])})
    groups = []
    for (beh, det), g in sorted(by_group.items()):
        p = _prec(g["correct"], g["incorrect"])
        sufficient = g["n"] >= MIN_REVIEWED
        sug = None
        if sufficient and p is not None:
            if p >= LOWER_TIER_PRECISION:
                sug = "精確度高，若整體誤判可接受，可考慮降一層偵測（以新規則集版本調整）"
            elif p < UPPER_TIER_PRECISION:
                sug = "精確度偏低：請調整規則，或改由 LLM 確認／判讀（升一層）"
        groups.append({"behavior": beh, "label": _LABEL.get(beh, beh), "detector": det, "reviewed": g["n"], "correct": g["correct"],
                       "incorrect": g["incorrect"], "unclear": g["unclear"], "precision": p, "sufficient": sufficient,
                       "evidenceInLatestRun": total_ev.get((beh, det)), "suggestion": sug, "rules": g["rules"]})
    run = batch.get_run(pools, run_id) if run_id is not None else None
    return {
        "run": run, "minReviewed": MIN_REVIEWED, "groups": groups,
        "agreement": (run or {}).get("stats", {}).get("agreement"),
        "limits": "抽樣只能衡量精確度，不能得知召回率（沒被抓到的行為不會出現在證據中）；樣本少於 " + str(MIN_REVIEWED) + " 筆的統計不具參考價值。",
    }


def _prec(correct: int, incorrect: int) -> float | None:
    d = correct + incorrect
    return round(correct / d, 4) if d else None
