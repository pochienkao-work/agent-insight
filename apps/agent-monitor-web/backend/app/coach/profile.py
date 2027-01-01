"""行為輪廓（FR-203）、協作成熟度（FR-204）、Agent 使用策略（FR-205）。純函式、確定性、可重現。

原則
- 輪廓描述『觀察到的傾向』，不是能力高低，更不推論想法；措辭一律是「觀察到…傾向」。同一個人可同時有多種傾向。
- 每個傾向由若干『可追溯的組成』計算（行為比率→Evidence Explorer，或可量測的事實）；組成不足一半時顯示『資料不足』。
- 成熟度＝分數門檻＋必要行為證據；資料不足時**不評等**；系統**不自動給 L5**（需要人工判定）；恆附免責，不得單獨作為考核／懲處依據。
- Agent 使用策略只做分布與流向，不以用量當能力。
"""
from __future__ import annotations

import statistics
from collections import Counter, defaultdict
from datetime import timedelta

from .analysis import TaskFeature
from .evidence import EvidenceResult
from .scoring import DISCLAIMER, ScoringResult, _is, _rate, _weight, merged_params

PROFILE_FORMULA_VERSION = "p1"
RELIABLE_CATEGORY_CONFIDENCE = 0.5   # 任務分類信心低於此值（例如 LLM 停用時的規則粗分）不用於輪廓

TENDENCY_LABEL = {
    "planner": "Planner（規劃型）", "explorer": "Explorer（探索型）", "problem_solver": "Problem Solver（問題解決型）",
    "executor": "Executor（執行型）", "reviewer": "Reviewer（品質檢查型）", "experimenter": "Experimenter（實驗探索型）",
    "orchestrator": "Orchestrator（Agent 協調型）",
}

#: 每個傾向的組成：(種類, 鍵, 適用/參數, 目標, 權重)
#:   rate     行為比率（scoring._rate）：鍵＝行為，參數＝適用任務類別
#:   cat      任務分類占比：鍵＝類別清單（以 | 分隔）
#:   fact     可量測事實：multi_tool（≥10 次工具呼叫的實質任務占比）、multi_model（用到 ≥2 個模型的任務占比）、multi_agent（有 ≥2 個來源各 ≥3 任務）
TENDENCIES: dict[str, list[tuple[str, str, str, float, float]]] = {
    "planner": [("rate", "task_planning", "substantive", 0.5, 2.0), ("rate", "decomposition", "substantive", 0.4, 1.0)],
    "explorer": [("rate", "decision_making", "substantive", 0.3, 1.0), ("cat", "Research|Architecture Design|Data Analysis", "", 0.25, 1.0)],
    "problem_solver": [("cat", "Debugging|Problem Solving", "", 0.3, 1.0), ("rate", "problem_definition", "all", 0.7, 1.0), ("rate", "critical_thinking", "substantive", 0.3, 1.0)],
    "executor": [("fact", "multi_tool", "", 0.6, 1.0)],
    "reviewer": [("rate", "result_verification", "substantive", 0.5, 2.0), ("rate", "review", "substantive", 0.15, 1.0)],
    "experimenter": [("fact", "multi_model", "", 0.15, 1.0), ("fact", "multi_agent", "", 1.0, 1.0)],
    "orchestrator": [("rate", "delegation", "complex", 0.2, 1.0), ("rate", "skill_invocation", "complex", 0.4, 1.0)],
}
LEVELS = [(0.75, "高"), (0.55, "中高"), (0.35, "中"), (0.0, "低")]

MATURITY_NAMES = {1: "Basic User", 2: "Effective User", 3: "Advanced User", 4: "AI Orchestrator", 5: "AI Native Professional"}
MATURITY_DEFAULTS = {"l2": 40.0, "l3": 60.0, "l4": 75.0}
#: 必要行為證據（在計分中有被可靠評估且出現過）：到達該等級前必須滿足
MATURITY_REQUIRED = {3: [("working", "task_planning"), ("thinking", "decomposition")], 4: [("collaboration", "skill_invocation"), ("collaboration", "delegation")]}


def _level(v: float) -> str:
    return next(label for th, label in LEVELS if v >= th)


# ------------------------------------------------------------------ 傾向

def _component(kind, key, arg, target, weight, ts, eval_by, cats, p) -> dict:
    base = {"kind": kind, "key": key, "target": target, "weight": weight}
    if kind == "rate":
        r = _rate(ts, key, arg, eval_by, p)
        usable = r["rate"] is not None and r["weight"] >= p["min_eligible"]
        return {**base, "appliesTo": arg, "x": r["rate"], "n": r["weight"], "used": usable,
                "reason": None if usable else ("需要 LLM 判讀" if r["fallbackTasks"] and not r["weight"] else "可評估任務不足或來源沒有此類資料")}
    if kind == "cat":
        reliable = [t for t in ts if cats.get(t.session_id, (None, 0))[1] >= RELIABLE_CATEGORY_CONFIDENCE]
        usable = len(reliable) >= max(p["min_tasks"], len(ts) * 0.5)
        names = set(key.split("|"))
        x = sum(1 for t in reliable if cats[t.session_id][0] in names) / len(reliable) if reliable else None
        return {**base, "x": None if x is None else round(x, 4), "n": len(reliable), "used": usable,
                "reason": None if usable else "任務分類的可信度不足（需要 LLM 判讀任務類別）"}
    if kind == "fact":
        return {**base, **_fact(key, ts, p)}
    raise ValueError(kind)


def _fact(key, ts, p) -> dict:
    if key == "multi_tool":
        sub = [t for t in ts if _is(t, "substantive", p)]
        if not sub:
            return {"x": None, "n": 0, "used": False, "reason": "沒有實質任務"}
        return {"x": round(sum(1 for t in sub if t.tool_calls >= 10) / len(sub), 4), "n": len(sub), "used": len(sub) >= p["min_eligible"], "reason": None}
    if key == "multi_model":
        known = [t for t in ts if t.models_used > 0]
        if len(known) < p["min_eligible"]:
            return {"x": None, "n": len(known), "used": False, "reason": "多數來源沒有模型欄位"}
        return {"x": round(sum(1 for t in known if t.models_used >= 2) / len(known), 4), "n": len(known), "used": True, "reason": None}
    if key == "multi_agent":
        per = Counter(t.source for t in ts)
        return {"x": 1.0 if sum(1 for n in per.values() if n >= 3) >= 2 else 0.0, "n": len(per), "used": len(ts) >= p["min_tasks"], "reason": None}
    raise ValueError(key)


def tendencies_for(ts, eval_by, cats, p) -> list[dict]:
    out = []
    for tkey, spec in TENDENCIES.items():
        comps = [_component(k, key, arg, target, w, ts, eval_by, cats, p) for k, key, arg, target, w in spec]
        total_w = sum(c["weight"] for c in comps)
        used = [c for c in comps if c["used"] and c["x"] is not None]
        used_w = sum(c["weight"] for c in used)
        if len(ts) < p["min_tasks"]:
            out.append({"key": tkey, "label": TENDENCY_LABEL[tkey], "level": None, "value": None, "status": "insufficient",
                        "reason": f"任務數 {len(ts)} 低於最少 {p['min_tasks']} 個", "components": comps})
        elif used_w < total_w * 0.5:
            out.append({"key": tkey, "label": TENDENCY_LABEL[tkey], "level": None, "value": None, "status": "insufficient",
                        "reason": "可可靠評估的組成不足一半（部分行為需要 LLM 判讀）", "components": comps})
        else:
            v = round(sum(min(1.0, c["x"] / c["target"]) * c["weight"] for c in used) / used_w, 4)
            out.append({"key": tkey, "label": TENDENCY_LABEL[tkey], "level": _level(v), "value": v, "status": "ok", "reason": None,
                        "statement": f"觀察到 {TENDENCY_LABEL[tkey]} 傾向：{_level(v)}", "components": comps})
    return out


# ------------------------------------------------------------------ 工作模式

def work_mode_for(ts, p) -> dict:
    vals = [t.tool_calls / t.user_turns for t in ts if t.user_turns > 0]
    if len(vals) < p["min_tasks"]:
        return {"label": None, "status": "insufficient", "reason": f"任務數 {len(vals)} 低於最少 {p['min_tasks']} 個", "basis": "measured"}
    med = statistics.median(vals)
    label = "對話為主" if med < 1 else ("對話與工具並用" if med <= 5 else "Agent 自主執行為主")
    return {"label": label, "status": "ok", "medianToolCallsPerTurn": round(med, 2), "tasks": len(vals), "basis": "measured",
            "statement": f"觀察到工作模式為「{label}」（每個使用者輪的工具呼叫中位數 {round(med, 2)}）"}


# ------------------------------------------------------------------ 成熟度

def maturity_for(sc_user: dict[str, object], p) -> dict:
    """sc_user：該使用者的 {dimension: Score}。"""
    th = {**MATURITY_DEFAULTS, **(p.get("maturity") or {})}
    base = {"disclaimer": DISCLAIMER, "calibration": "uncalibrated", "formulaVersion": PROFILE_FORMULA_VERSION,
            "l5Note": "L5（AI Native Professional）需要人工判定，系統不會自動給出。"}
    overall = sc_user.get("overall")
    if overall is None or overall.status != "ok":
        return {**base, "status": "insufficient", "level": None, "name": None,
                "reason": (overall.reason if overall else None) or "資料不足，不評等"}
    score = overall.score
    by_score = 1 if score < th["l2"] else 2 if score < th["l3"] else 3 if score < th["l4"] else 4
    checks = []
    level = by_score
    for lvl in (3, 4):
        if by_score >= lvl:
            ok_all = True
            for dim, beh in MATURITY_REQUIRED[lvl]:
                s = sc_user.get(dim)
                comp = next((c for c in (s.components if s else []) if c.get("behavior") == beh), None)
                ok = bool(comp and comp.get("usedInScore") and comp.get("presentTasks", 0) > 0)
                checks.append({"level": lvl, "dimension": dim, "behavior": beh, "ok": ok})
                ok_all &= ok
            if not ok_all and level >= lvl:
                level = lvl - 1
    gated = level < by_score
    return {**base, "status": "ok", "level": f"L{level}", "levelNumber": level, "name": MATURITY_NAMES[level], "byScore": f"L{by_score}",
            "overallScore": score, "gatedByEvidence": gated, "requiredEvidence": checks, "thresholds": th,
            "reason": "分數達標但缺少必要行為證據，降一級" if gated else None,
            "statement": f"觀察到協作成熟度為 L{level}（{MATURITY_NAMES[level]}）；依據整體分數 {score} 與必要行為證據"}


# ------------------------------------------------------------------ Agent 使用策略（FR-205）

def _bigrams(text: str) -> set[str]:
    t = "".join(text.split()).lower()
    return {t[i : i + 2] for i in range(len(t) - 1)}


def strategy_for(ts, first_text, cats, eval_by, p, window_hours=24, repeat_window_hours=2, similarity=0.6) -> dict:
    n = len(ts)
    by_src = Counter(t.source for t in ts)
    models: dict[str, Counter] = defaultdict(Counter)
    for t in ts:
        if t.primary_model:
            models[t.source][t.primary_model] += 1
    ordered = sorted((t for t in ts if t.started_at), key=lambda t: (t.started_at, t.session_id))
    trans: Counter = Counter()
    for a, b in zip(ordered, ordered[1:]):
        if a.source != b.source and b.started_at - a.started_at <= timedelta(hours=window_hours):
            trans[f"{a.source}→{b.source}"] += 1
    pairs = []
    for i, a in enumerate(ordered):
        ta = first_text.get(a.session_id, "")
        if len(ta) < 10:
            continue
        ba = _bigrams(ta)
        for b in ordered[i + 1 :]:
            if b.started_at - a.started_at > timedelta(hours=repeat_window_hours):
                break
            if b.source == a.source:
                continue
            tb = first_text.get(b.session_id, "")
            if len(tb) < 10:
                continue
            bb = _bigrams(tb)
            if ba and bb and len(ba & bb) / len(ba | bb) >= similarity:
                pairs.append({"sessions": [a.session_id, b.session_id], "sources": [a.source, b.source]})
    cat_by_src: dict[str, Counter] = defaultdict(Counter)
    reliable = 0
    for t in ts:
        c = cats.get(t.session_id)
        if c and c[1] >= RELIABLE_CATEGORY_CONFIDENCE:
            cat_by_src[t.source][c[0]] += 1
            reliable += 1
    sub = [t for t in ts if _is(t, "complex", p)]
    deleg = _rate(sub, "delegation", "all", eval_by, p) if sub else None
    return {
        "tasks": n, "basis": "measured",
        "agentDistribution": [{"source": s, "tasks": c, "share": round(c / n, 4)} for s, c in sorted(by_src.items())] if n else [],
        "modelDistribution": {s: [{"model": m, "tasks": c} for m, c in cnt.most_common()] for s, cnt in sorted(models.items())},
        "modelsUnknownSources": sorted({t.source for t in ts if not t.primary_model}),
        "crossAgentTransitions": dict(sorted(trans.items())),
        "repeatedDelegation": {"pairs": len(pairs), "examples": pairs[:5],
                               "definition": f"{repeat_window_hours} 小時內、不同 Agent、第一則使用者訊息相似度 ≥ {similarity}（字元二元組 Jaccard）"},
        "sidechain": {"complexTasks": len(sub), "withDelegation": None if deleg is None else deleg["presentTasks"],
                      "reliable": bool(deleg and deleg["weight"] >= p["min_eligible"])},
        "categoryBySource": {s: dict(c) for s, c in sorted(cat_by_src.items())} if reliable >= max(p["min_tasks"], n * 0.5) else None,
        "categoryNote": None if reliable >= max(p["min_tasks"], n * 0.5) else "任務分類的可信度不足（需要 LLM 判讀），不呈現依任務類型的選擇分布",
        "note": "只呈現分布與流向；不以用量或切換次數當作能力。",
    }


# ------------------------------------------------------------------ 彙整

def compute(tasks: list[TaskFeature], ev: EvidenceResult, sc: ScoringResult, rule_params: dict | None) -> dict[int, dict]:
    p = merged_params(rule_params)
    p["maturity"] = (rule_params or {}).get("maturity") or {}
    eval_by = {(e.session_id, e.behavior): e for e in sc.evals}
    by_user: dict[int, list[TaskFeature]] = defaultdict(list)
    for t in tasks:
        by_user[t.user_id].append(t)
    scores_by_user: dict[int, dict] = defaultdict(dict)
    for s in sc.scores:
        scores_by_user[s.user_id][s.dimension] = s
    out = {}
    for uid, ts in sorted(by_user.items()):
        out[uid] = {
            "tendencies": tendencies_for(ts, eval_by, ev.categories, p),
            "workMode": work_mode_for(ts, p),
            "maturity": maturity_for(scores_by_user[uid], p),
            "strategy": strategy_for(ts, ev.first_text, ev.categories, eval_by, p),
        }
    return out
