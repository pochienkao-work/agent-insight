"""成長趨勢（FR-502）與成長問題回答（FR-503）。

原則（spec）
- **規則版本不同的快照不可直接比較**：趨勢的差異只在『相同規則版本與公式版本』的相鄰快照之間計算，其餘並列但標示不可比較。
- **覆蓋率變動不得被當成能力變化**：兩端覆蓋率差 ≥ 0.2 時，回答一律是『資料不足』並說明原因。
- 回答只用最近一段『同一規則版本』的快照，至少 2 個月；每個回答附起訖月份與數值，可追溯到快照。
- 措辭中性：只描述數值的變化方向，不評價個人。
"""
from __future__ import annotations

from ..db import Pools, dict_exec
from .snapshots import INDICATORS

EPS_SCORE = 5.0         # 分數類（0–100）變動達此值才算有變化
EPS_RATE = 0.05
EPS_COUNT = 1.0
COVERAGE_SHIFT = 0.2    # 兩端覆蓋率差達此值：不能把差異當成能力變化

INDICATOR_LABEL = {"thinking": "Thinking", "planning": "Planning", "execution": "Execution", "verification": "Verification", "collaboration": "Collaboration"}
#: key → (問題, 來源種類, 欄位, 越高越好, 變動門檻)
QUESTIONS = (
    ("understands_agent", "是否越來越懂得使用 Agent？", "indicator", "collaboration", True, EPS_SCORE, "Agent Collaboration 分數"),
    ("less_rework", "是否減少返工？", "signal", "reworkRate", False, EPS_RATE, "返工率"),
    ("uses_skills", "是否更善用 Skill？", "signal", "skillRate", True, EPS_RATE, "複雜任務中呼叫 Skill 的比率"),
    ("multi_agent", "是否更常運用多個 Agent？", "signal", "agentsUsed", True, EPS_COUNT, "同時使用（各 ≥3 任務）的 Agent 數"),
)
NO_SNAPSHOTS = {"available": False, "message": "尚無歷史快照（月度快照於成長趨勢功能啟用後才會累積）"}


def load_snapshots(pools: Pools, user_id: int) -> list[dict]:
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT month, rule_version, formula_versions, tasks, indicators, signals, calibration, created_at FROM coach_snapshot WHERE user_id = %s ORDER BY month, rule_version",
            (user_id,),
        ).fetchall()
    return rows


def _key(r: dict) -> tuple:
    return (r["rule_version"], (r["formula_versions"] or {}).get("score"))


def _series(rows: list[dict], indicator: str) -> list[dict]:
    pts: list[dict] = []
    for r in rows:
        ind = (r["indicators"] or {}).get(indicator) or {}
        p = {"month": r["month"], "ruleVersion": r["rule_version"], "formula": (r["formula_versions"] or {}).get("score"), "value": ind.get("value"),
             "status": ind.get("status", "none"), "coverage": ind.get("coverage"), "n": ind.get("n", 0), "reason": ind.get("reason"),
             "comparableWithPrevious": None, "delta": None, "coverageShift": False, "note": None}
        prev = pts[-1] if pts else None
        if prev:
            same = (prev["ruleVersion"], prev["formula"]) == (p["ruleVersion"], p["formula"])
            ok = prev["value"] is not None and p["value"] is not None and prev["status"] == "ok" and p["status"] == "ok"
            p["comparableWithPrevious"] = same and ok and prev["month"] != p["month"]
            if not same:
                p["note"] = "規則或公式版本不同，不可直接比較"
            elif not ok:
                p["note"] = "其中一個月資料不足，無法比較"
            elif p["comparableWithPrevious"]:
                p["delta"] = round(p["value"] - prev["value"], 1)
                if p["coverage"] is not None and prev["coverage"] is not None and abs(p["coverage"] - prev["coverage"]) >= COVERAGE_SHIFT:
                    p["coverageShift"] = True
                    p["note"] = "覆蓋率變動較大，差異不能視為能力變化"
        pts.append(p)
    return pts


def _answer(rows: list[dict], key, question, kind, field, higher, eps, label) -> dict:
    base = {"key": key, "question": question, "indicator": label, "state": "insufficient", "text": None, "from": None, "to": None, "months": 0}

    def val(r):
        src = (r["indicators"] or {}).get(field) if kind == "indicator" else (r["signals"] or {})
        if kind == "indicator":
            return (src or {}).get("value") if (src or {}).get("status") == "ok" else None, (src or {}).get("coverage")
        return (src or {}).get(field), None

    pts = [(r, *val(r)) for r in rows]
    pts = [p for p in pts if p[1] is not None]
    if not pts:
        return {**base, "text": "目前沒有足夠可靠的快照資料可以回答。"}
    # 最近一段『同一規則版本與公式版本』
    seg = [pts[-1]]
    for p in reversed(pts[:-1]):
        if _key(p[0]) == _key(seg[0][0]):
            seg.insert(0, p)
        else:
            break
    months = sorted({p[0]["month"] for p in seg})
    base["months"] = len(months)
    if len(months) < 2:
        why = "快照不足 2 個月" if len(pts) < 2 else "規則或公式版本改變後，同一版本的快照不足 2 個月，不可跨版本比較"
        return {**base, "text": f"{why}，目前無法回答。"}
    first, last = seg[0], seg[-1]
    if first[2] is not None and last[2] is not None and abs(last[2] - first[2]) >= COVERAGE_SHIFT:
        return {**base, "from": {"month": first[0]["month"], "value": first[1]}, "to": {"month": last[0]["month"], "value": last[1]},
                "text": f"覆蓋率由 {round(first[2] * 100)}% 變為 {round(last[2] * 100)}%，數值變化不能視為能力變化，因此不下結論。"}
    delta = last[1] - first[1]
    signed = delta if higher else -delta
    state = "improving" if signed >= eps else "declining" if signed <= -eps else "flat"
    unit = lambda v: f"{v:.2f}" if isinstance(v, float) and v <= 1 and field in ("reworkRate", "skillRate") else (f"{v:.1f}" if isinstance(v, float) else str(v))  # noqa: E731
    word = {"improving": "朝期望的方向變化", "declining": "朝相反的方向變化", "flat": "沒有明顯變化"}[state]
    return {**base, "state": state, "from": {"month": first[0]["month"], "value": first[1]}, "to": {"month": last[0]["month"], "value": last[1]},
            "text": f"{label}由 {unit(first[1])}（{first[0]['month']}）變為 {unit(last[1])}（{last[0]['month']}）：{word}。"}


def trend(pools: Pools, user_id: int) -> dict:
    rows = load_snapshots(pools, user_id)
    if not rows:
        return {**NO_SNAPSHOTS, "months": 0, "series": {}, "answers": []}
    return {
        "available": True, "months": len({r["month"] for r in rows}), "calibration": rows[-1]["calibration"],
        "series": {k: _series(rows, k) for k in INDICATORS}, "labels": INDICATOR_LABEL,
        "answers": [_answer(rows, *q) for q in QUESTIONS],
        "notes": ["規則或公式版本不同的快照並列呈現，但不可直接比較。", "覆蓋率變動較大時，差異不能視為能力變化。", "分數尚未校準；趨勢只描述數值變化，不代表能力高低。"],
    }
