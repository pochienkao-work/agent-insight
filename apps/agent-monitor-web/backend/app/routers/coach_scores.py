"""維度分數與效率指標 API（FR-201、FR-202）。個人層級：經 authorize_subject（本人／管理員）；口徑說明對所有登入者公開。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_user
from ..coach import access, batch, scoring
from ..db import dict_exec

router = APIRouter(prefix="/coach")

_METRIC_LABEL = {
    "task_completion": "任務完成度（代理）", "first_pass_rate": "首次通過率（保守下界）", "rework_rate": "返工率",
    "avg_iterations": "平均互動輪數", "verification_rate": "驗證跡象比例", "task_duration_median_s": "作用時長中位數（秒）",
}
_DIM_ORDER = ["thinking", "working", "collaboration", "overall"]


def method_doc() -> dict:
    p = scoring.merged_params(None)
    return {
        "formulaVersion": scoring.FORMULA_VERSION, "metricFormulaVersion": scoring.METRIC_FORMULA_VERSION, "calibration": scoring.CALIBRATION,
        "disclaimer": scoring.DISCLAIMER,
        "principles": [
            "能力不等於用量：不使用 token、成本、prompt 數或 Skill 呼叫次數當分數。",
            "缺資料不扣分：沒有可靠偵測的行為不計入；資料不足時顯示『資料不足』，不是 0 分。",
            "只計可靠評估的任務：欄位即事實（A 層）與 LLM 實際處理成功的 B／C 層才計入；退回粗略規則的結果預設不計分。",
            "比率而非次數：每個行為的分數 = 在適用任務中出現該行為的比例 ÷ 目標比例（上限 100）；返工為反向。目標比例是暫行值，尚未校準。",
            "維度分數 = 可用行為子分數的平均；整體 = 有足夠資料的維度的等權平均，缺維度時重新正規化並標示。",
        ],
        "parameters": {k: v for k, v in p.items() if k != "targets"},
        "targets": p["targets"],
        "dimensions": {
            d: [{"behavior": b, "appliesTo": {"all": "全部任務", "substantive": "有實質內容的任務（≥2 輪或 ≥5 次工具呼叫）",
                                              "multi_turn": "多輪任務（≥2 輪）", "complex": "較複雜的任務（≥4 輪或 ≥10 次工具呼叫）"}[cls],
                 "direction": "越高越好" if direction == "up" else "越低越好"} for b, cls, direction in spec]
            for d, spec in scoring.DIMENSIONS.items()
        },
        "dimensionLabels": scoring.DIMENSION_LABEL,
        "metrics": {k: v for k, v in _METRIC_LABEL.items()},
        "notCovered": ["探索（方案探索）", "邏輯推進", "Context 管理（資料不足，MVP 不納入）"],
    }


def _scores(request: Request, user: CurrentUser, subject_user_id: int) -> dict:
    subject = access.authorize_subject(request, user, subject_user_id, "subject.scores")
    pools = request.app.state.pools
    run_id = batch.latest_succeeded_run_id(pools)
    out = {"subjectCode": subject.code, "run": batch.get_run(pools, run_id) if run_id is not None else None, "disclaimer": scoring.DISCLAIMER,
           "calibration": scoring.CALIBRATION, "formulaVersion": scoring.FORMULA_VERSION, "scores": [], "metrics": []}
    if run_id is None:
        return out
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT dimension, score, status, reason, tasks, evidence_count, coverage, components, formula_version, calibration "
            "FROM coach_score WHERE run_id = %s AND user_id = %s",
            (run_id, subject_user_id),
        ).fetchall()
        mets = dict_exec(
            conn,
            "SELECT source, metric, value, numerator, denominator, sample_n, formula_version, basis, reason FROM coach_metric "
            "WHERE run_id = %s AND user_id = %s ORDER BY (source <> 'all'), source, metric",
            (run_id, subject_user_id),
        ).fetchall()
    out["scores"] = sorted(
        [
            {"dimension": r["dimension"], "label": scoring.DIMENSION_LABEL[r["dimension"]], "score": float(r["score"]) if r["score"] is not None else None,
             "status": r["status"], "reason": r["reason"], "tasks": r["tasks"], "evidenceCount": r["evidence_count"],
             "coverage": float(r["coverage"]) if r["coverage"] is not None else None, "components": r["components"],
             "formulaVersion": r["formula_version"], "calibration": r["calibration"]}
            for r in rows
        ],
        key=lambda x: _DIM_ORDER.index(x["dimension"]),
    )
    out["metrics"] = [
        {"source": m["source"], "metric": m["metric"], "label": _METRIC_LABEL.get(m["metric"], m["metric"]),
         "value": float(m["value"]) if m["value"] is not None else None,
         "numerator": float(m["numerator"]) if m["numerator"] is not None else None,
         "denominator": float(m["denominator"]) if m["denominator"] is not None else None,
         "sampleN": m["sample_n"], "formulaVersion": m["formula_version"], "basis": m["basis"], "reason": m["reason"]}
        for m in mets
    ]
    return out


@router.get("/scoring-method")
def scoring_method(_: CurrentUser = Depends(require_user)) -> dict:
    return method_doc()


@router.get("/me/scores")
def my_scores(request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _scores(request, user, user.id)


@router.get("/subjects/{user_id}/scores")
def subject_scores(user_id: int, request: Request, user: CurrentUser = Depends(require_user)) -> dict:
    return _scores(request, user, user_id)
