"""效率指標（FR-201）與維度分數（FR-202）。純函式、確定性、可重現。

口徑原則（spec §6.3、AGENTS.md）
- **能力不等於用量**：分數不使用 token、成本、prompt 數或 Skill 呼叫次數；本模組不讀取 usage 資料。
- **缺資料不扣分**：沒有可靠偵測的行為不計入；資料不足時分數為 NULL（顯示『資料不足』），不是 0 分。
- **只計『可靠評估』的任務**：A 層（欄位即事實）與 LLM 實際處理成功的 B／C 層才計入；LLM 不可用而退回粗略規則的結果預設不計分
  （fallback_weight 預設 0，可由規則集調整為 0～1 的權重，調整後分數須視為低可信）。
- **比率而非次數**：每個行為的分數來自『在適用任務中出現該行為的比例』對『目標比例』；目標比例是暫行值，**尚未校準**。
- 同一個證據不重複計入兩個維度（decomposition 只放 Thinking）。
- 維度分數附樣本數、有效覆蓋率、公式版本與逐行為的組成，可逐項追溯到證據（Evidence Explorer）。
"""
from __future__ import annotations

import statistics
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from .analysis import TaskFeature
from .evidence import EvidenceResult

FORMULA_VERSION = "s1"
METRIC_FORMULA_VERSION = "m1"
CALIBRATION = "uncalibrated"

DEFAULTS: dict = {
    "coverage_threshold": 0.5,      # 維度有效覆蓋率門檻（spec §6.3 暫行值）
    "min_tasks": 5,                 # 最少任務數（spec §6.3 暫行值）
    "min_eligible": 3,              # 單一行為至少要有幾個（加權）可評估的適用任務才納入分數
    "min_dimensions_for_overall": 2,  # 至少幾個維度有足夠資料才產生整體分數（只剩 1 個維度時，整體分數會被誤讀為整體能力）
    "present_min_confidence": 0.3,  # 證據信心達此值才算『出現』
    "fallback_weight": 0.0,         # 退回粗略規則的任務權重（0＝不計分；不建議調高：後備規則的信心上限低於 present_min_confidence，調高只會讓比率偏低）
    "substantive_min_user_turns": 2,
    "substantive_min_tool_calls": 5,
    "complex_min_user_turns": 4,
    "complex_min_tool_calls": 10,
    "idle_hours": 2,                # 完成度代理指標：最後活動距資料集最新時間至少這麼久才算已閒置
    "rework_ceiling": 0.5,          # 返工率達此值時該項為 0 分
    "targets": {                    # 『持續實踐』的參考比率（暫行、未校準）
        "problem_definition": 0.7, "context_building": 0.7, "decomposition": 0.4, "critical_thinking": 0.3,
        "decision_making": 0.3, "requirement_refinement": 0.4, "task_planning": 0.5, "result_verification": 0.5,
        "skill_invocation": 0.4, "delegation": 0.2,
    },
}

#: 維度 → [(行為, 適用任務類別, 方向)]。dimension 內等權；方向 up＝比例越高越好，down＝越低越好（返工）
DIMENSIONS: dict[str, list[tuple[str, str, str]]] = {
    "thinking": [
        ("problem_definition", "all", "up"), ("context_building", "all", "up"), ("decomposition", "substantive", "up"),
        ("critical_thinking", "substantive", "up"), ("decision_making", "substantive", "up"), ("requirement_refinement", "multi_turn", "up"),
    ],
    "working": [("task_planning", "substantive", "up"), ("result_verification", "substantive", "up"), ("rework", "substantive", "down")],
    "collaboration": [("skill_invocation", "complex", "up"), ("delegation", "complex", "up")],
}
DIMENSION_LABEL = {"thinking": "思考模式", "working": "工作模式", "collaboration": "Agent 協作", "overall": "整體"}
DISCLAIMER = "分數是依可觀察的互動紀錄推得的暫行指標（尚未校準），不代表個人能力；不得單獨作為考核、績效排名或懲處的依據。資料沒有記錄，不等於沒有做。"


def merged_params(rule_params: dict | None) -> dict:
    p = {**DEFAULTS, **(rule_params or {})}
    p["targets"] = {**DEFAULTS["targets"], **((rule_params or {}).get("targets") or {})}
    return p


# ------------------------------------------------------------------ 任務類別

def _is(task: TaskFeature, cls: str, p: dict) -> bool:
    if cls == "all":
        return True
    if cls == "multi_turn":
        return task.user_turns >= 2
    if cls == "substantive":
        return task.user_turns >= p["substantive_min_user_turns"] or task.tool_calls >= p["substantive_min_tool_calls"]
    if cls == "complex":
        return task.tool_calls >= p["complex_min_tool_calls"] or task.user_turns >= p["complex_min_user_turns"]
    raise ValueError(cls)


@dataclass
class Metric:
    user_id: int
    source: str
    metric: str
    value: float | None
    numerator: float | None
    denominator: float | None
    sample_n: int
    basis: str
    reason: str | None = None


@dataclass
class Score:
    user_id: int
    dimension: str
    score: float | None
    status: str
    reason: str | None
    tasks: int
    evidence_count: int
    coverage: float | None
    components: list[dict] = field(default_factory=list)


@dataclass
class TaskEval:
    user_id: int
    source: str
    session_id: str
    behavior: str
    basis: str
    present: bool
    max_confidence: float | None


@dataclass
class ScoringResult:
    metrics: list[Metric] = field(default_factory=list)
    scores: list[Score] = field(default_factory=list)
    evals: list[TaskEval] = field(default_factory=list)


def _weight(basis: str | None, p: dict) -> float:
    if basis in ("fact", "llm"):
        return 1.0
    if basis == "fallback":
        return float(p["fallback_weight"])
    return 0.0


def compute(tasks: list[TaskFeature], ev: EvidenceResult, rule_params: dict | None, as_of: datetime | None) -> ScoringResult:
    p = merged_params(rule_params)
    out = ScoringResult()
    best: dict[tuple[str, str], float] = {}
    for r in ev.rows:
        k = (r.session_id, r.behavior)
        best[k] = max(best.get(k, 0.0), r.confidence)
    ev_count: dict[tuple[int, str], int] = defaultdict(int)
    for r in ev.rows:
        if r.confidence >= p["present_min_confidence"]:
            ev_count[(r.user_id, r.behavior)] += 1

    for (sid, beh), (uid, src, basis) in sorted(ev.evals.items()):
        mc = best.get((sid, beh))
        out.evals.append(TaskEval(uid, src, sid, beh, basis, mc is not None and mc >= p["present_min_confidence"], round(mc, 3) if mc is not None else None))
    eval_by = {(e.session_id, e.behavior): e for e in out.evals}

    by_user: dict[int, list[TaskFeature]] = defaultdict(list)
    for t in tasks:
        by_user[t.user_id].append(t)

    for uid in sorted(by_user):
        ts = by_user[uid]
        out.metrics.extend(_metrics_for(uid, ts, eval_by, p, as_of))
        out.scores.extend(_scores_for(uid, ts, eval_by, ev_count, p))
    return out


# ------------------------------------------------------------------ 比率與行為分數

def _rate(ts: list[TaskFeature], behavior: str, cls: str, eval_by: dict, p: dict) -> dict:
    cls_tasks = [t for t in ts if _is(t, cls, p)]
    sw = sp = 0.0
    n_present = n_fallback = n_eval = 0
    for t in cls_tasks:
        e = eval_by.get((t.session_id, behavior))
        if e is None:
            continue
        n_eval += 1
        w = _weight(e.basis, p)
        if e.basis == "fallback":
            n_fallback += 1
        sw += w
        if e.present:
            sp += w
            n_present += 1
    cov = (sw / len(cls_tasks)) if cls_tasks else None
    return {
        "classTasks": len(cls_tasks), "evaluatedTasks": n_eval, "weight": round(sw, 3), "presentTasks": n_present,
        "fallbackTasks": n_fallback, "coverage": None if cov is None else round(cov, 4), "rate": round(sp / sw, 4) if sw > 0 else None,
    }


def _no_rate_reason(r: dict) -> str:
    if r["classTasks"] == 0:
        return "沒有適用的任務"
    if r["fallbackTasks"] > 0 and r["weight"] == 0:
        return "需要 LLM 判讀（目前只有粗略規則後備，不計分）"
    return "來源沒有此類資料，或缺少所需欄位"


def _behavior_score(rate: float | None, target: float, direction: str, ceiling: float) -> float | None:
    if rate is None:
        return None
    if direction == "down":
        return round(100.0 * (1.0 - min(1.0, rate / ceiling)), 1)
    return round(min(100.0, 100.0 * rate / target), 1)


def _scores_for(uid: int, ts: list[TaskFeature], eval_by: dict, ev_count: dict, p: dict) -> list[Score]:
    scores: list[Score] = []
    ok_scores: dict[str, float] = {}
    missing: dict[str, str] = {}
    for dim, spec in DIMENSIONS.items():
        comps = []
        for beh, cls, direction in spec:
            r = _rate(ts, beh, cls, eval_by, p)
            target = p["targets"].get(beh)
            sub = _behavior_score(r["rate"], target if target else 1.0, direction, p["rework_ceiling"])
            usable = sub is not None and r["weight"] >= p["min_eligible"]
            status = "ok" if usable else ("low_sample" if sub is not None else "no_data")
            comps.append({
                "behavior": beh, "class": cls, "direction": direction, "target": target if direction == "up" else p["rework_ceiling"],
                **r, "subScore": sub, "usedInScore": usable, "status": status,
                "reason": None if usable else (_no_rate_reason(r) if sub is None else f"可評估任務不足 {p['min_eligible']} 個"),
            })
        dim_cov = round(sum((c["coverage"] or 0.0) for c in comps) / len(comps), 4)
        evidence = sum(ev_count.get((uid, c["behavior"]), 0) for c in comps)
        used = [c for c in comps if c["usedInScore"]]
        reason = None
        if len(ts) < p["min_tasks"]:
            reason = f"任務數 {len(ts)} 低於最少 {p['min_tasks']} 個"
        elif dim_cov < p["coverage_threshold"]:
            reason = f"有效覆蓋率 {round(dim_cov * 100)}% 低於門檻 {round(p['coverage_threshold'] * 100)}%（多數行為尚無可靠的偵測；B／C 層行為需要 LLM 判讀）"
        elif not used:
            reason = "可評估的任務樣本不足"
        if reason is None:
            score = round(sum(c["subScore"] for c in used) / len(used), 1)
            ok_scores[dim] = score
            scores.append(Score(uid, dim, score, "ok", None, len(ts), evidence, dim_cov, comps))
        else:
            missing[dim] = reason
            scores.append(Score(uid, dim, None, "insufficient", reason, len(ts), evidence, dim_cov, comps))
    # Overall：只對有足夠資料的維度等權平均；缺維度時重新正規化並標示
    comps = [{"dimension": d, "score": ok_scores.get(d), "included": d in ok_scores, "reason": missing.get(d)} for d in DIMENSIONS]
    if 0 < len(ok_scores) < p["min_dimensions_for_overall"]:
        scores.append(Score(uid, "overall", None, "insufficient",
                            f"只有 {len(ok_scores)}/{len(DIMENSIONS)} 個維度有足夠資料（至少需要 {p['min_dimensions_for_overall']} 個），不產生整體分數", len(ts), 0, None, comps))
    elif ok_scores:
        scores.append(Score(uid, "overall", round(sum(ok_scores.values()) / len(ok_scores), 1), "ok",
                            None if not missing else f"僅含 {len(ok_scores)}/{len(DIMENSIONS)} 個維度（其餘資料不足，已重新正規化）",
                            len(ts), sum(s.evidence_count for s in scores), None, comps))
    else:
        scores.append(Score(uid, "overall", None, "insufficient", "所有維度資料都不足", len(ts), 0, None, comps))
    return scores


# ------------------------------------------------------------------ 效率指標

def _metrics_for(uid: int, ts: list[TaskFeature], eval_by: dict, p: dict, as_of: datetime | None) -> list[Metric]:
    out: list[Metric] = []
    groups: dict[str, list[TaskFeature]] = {"all": ts}
    for t in ts:
        groups.setdefault(t.source, []).append(t)
    for src in sorted(groups, key=lambda s: (s != "all", s)):
        g = groups[src]
        out.append(_completion(uid, src, g, p, as_of))
        out.append(_avg_iterations(uid, src, g))
        out.append(_duration(uid, src, g))
        out.append(_eval_rate(uid, src, g, "result_verification", "verification_rate", eval_by, p))
        out.append(_eval_rate(uid, src, g, "rework", "rework_rate", eval_by, p))
        out.append(_first_pass(uid, src, g, eval_by, p))
    return out


def _completion(uid, src, g, p, as_of) -> Metric:
    """任務完成度（代理）：已閒置的任務中，以 Agent 回應結束（而不是停在使用者訊息）的比例。
    只代表『沒有被中途放棄』，**不代表目標確實達成**。"""
    if as_of is None:
        return Metric(uid, src, "task_completion", None, None, None, 0, "inferred", "沒有資料集時間基準")
    cutoff = as_of - timedelta(hours=p["idle_hours"])
    idle = [t for t in g if t.ended_at is not None and t.ended_at <= cutoff and t.last_role is not None]
    if not idle:
        return Metric(uid, src, "task_completion", None, None, None, 0, "inferred", "沒有已閒置的任務")
    n = sum(1 for t in idle if t.last_role == "assistant")
    return Metric(uid, src, "task_completion", round(n / len(idle), 4), n, len(idle), len(idle), "inferred")


def _avg_iterations(uid, src, g) -> Metric:
    n = sum(t.user_turns for t in g)
    return Metric(uid, src, "avg_iterations", round(n / len(g), 4), n, len(g), len(g), "measured")


def _duration(uid, src, g) -> Metric:
    vals = [t.active_seconds for t in g if t.active_seconds]
    if not vals:
        return Metric(uid, src, "task_duration_median_s", None, None, None, 0, "measured", "沒有可計算作用時長的任務（單一訊息或間隔都超過 30 分鐘）")
    return Metric(uid, src, "task_duration_median_s", float(statistics.median(vals)), None, None, len(vals), "measured")


def _eval_rate(uid, src, g, behavior, metric, eval_by, p) -> Metric:
    r = _rate(g, behavior, "substantive", eval_by, p)
    if r["rate"] is None or r["weight"] < p["min_eligible"]:
        return Metric(uid, src, metric, None, None, r["weight"], r["evaluatedTasks"], "inferred",
                      _no_rate_reason(r) if r["rate"] is None else f"可評估任務不足 {p['min_eligible']} 個")
    return Metric(uid, src, metric, r["rate"], r["presentTasks"], r["weight"], r["evaluatedTasks"], "inferred")


def _first_pass(uid, src, g, eval_by, p) -> Metric:
    """首次通過率（保守下界）：同時被可靠評估過『返工』與『需求修正』的適用任務中，兩者都沒有出現的比例。"""
    sub = [t for t in g if _is(t, "substantive", p)]
    num = den = 0
    for t in sub:
        a, b = eval_by.get((t.session_id, "rework")), eval_by.get((t.session_id, "requirement_refinement"))
        if a is None or b is None or _weight(a.basis, p) == 0 or _weight(b.basis, p) == 0:
            continue
        den += 1
        if not a.present and not b.present:
            num += 1
    if den < p["min_eligible"]:
        why = "需要 LLM 判讀（返工與需求修正目前沒有可靠評估）" if den == 0 else f"可評估任務不足 {p['min_eligible']} 個"
        return Metric(uid, src, "first_pass_rate", None, None, den, den, "inferred", why)
    return Metric(uid, src, "first_pass_rate", round(num / den, 4), num, den, den, "inferred")
