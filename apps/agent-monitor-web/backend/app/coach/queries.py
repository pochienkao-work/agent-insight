"""讀取已寫入 web.coach_* 的批次結果（唯讀查詢）。個人層級的函式呼叫前必須已通過 access.authorize_subject。"""
from __future__ import annotations

from ..db import Pools, dict_exec
from . import batch, feasibility

INSTALLED_NOTE = "『安裝』沒有資料來源：AgentMonitor 未採集已安裝的 Skill 清單，目前只能統計被呼叫、被歸屬與被提及。"
CALLED_NOTE = "非 Claude 來源的『被呼叫』為讀取 SKILL.md 的推估（讀取不等於使用）。"


def _status(coverage: float | None, total: int, params: dict, static: str | None = None) -> str:
    """sufficient：足以評估；insufficient：資料不足（coverage 低於門檻或任務數不足）；
    unavailable：該來源沒有這類資料（靜態判斷為『不可』）；none：該來源沒有任務。"""
    if total == 0:
        return "none"
    if static == feasibility.NO:
        return "unavailable"
    if total < int(params.get("min_tasks", 5)) or coverage is None or coverage < float(params.get("coverage_threshold", 0.5)):
        return "insufficient"
    return "sufficient"


def _category_status(cat: feasibility.DataCategory, coverage: float | None, observed: int, total: int, params: dict, static: str | None) -> str:
    """資料類別的狀態。
    completeness（用量、回應文字）：沿用 _status 的門檻判斷。
    capability（Tool Call、檔案路徑、Skill、測試事件）：視使用情境才會出現，低比例不代表缺漏，
    因此只回報 unavailable（來源不支援）、observed（本期有觀察到）、not_observed（來源支援但本期沒有觀察到），
    絕不回報 insufficient，也不可據此扣分。"""
    if total == 0:
        return "none"
    if static == feasibility.NO:
        return "unavailable"
    if cat.kind == feasibility.COMPLETENESS:
        return _status(coverage, total, params, static)
    return "observed" if observed > 0 else "not_observed"


def _category_row(cat: feasibility.DataCategory, source: str, observed: int, total: int, params: dict) -> dict:
    cov = round(observed / total, 4) if total else None
    static = cat.source_detectability().get(source)
    return {
        "category": cat.key, "label": cat.label, "kind": cat.kind, "observableSessions": observed, "totalSessions": total,
        "coverage": cov, "status": _category_status(cat, cov, observed, total, params, static), "staticDetectability": static,
        "note": cat.note,
    }


def _run_header(pools: Pools, run_id: int | None) -> dict | None:
    return batch.get_run(pools, run_id) if run_id is not None else None


def coverage_for_subject(pools: Pools, user_id: int) -> dict:
    run_id = batch.latest_succeeded_run_id(pools)
    rule = batch.get_rule_set(pools)
    out = {"run": _run_header(pools, run_id), "params": rule["params"], "sources": []}
    if run_id is None:
        return out
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT source, behavior, observable_sessions, total_sessions, coverage FROM coach_coverage "
            "WHERE run_id = %s AND user_id = %s ORDER BY source, behavior",
            (run_id, user_id),
        ).fetchall()
        cat_rows = dict_exec(
            conn,
            "SELECT source, category, observable_sessions, total_sessions FROM coach_data_coverage "
            "WHERE run_id = %s AND user_id = %s ORDER BY source, category",
            (run_id, user_id),
        ).fetchall()
    by_source: dict[str, list[dict]] = {}
    order = {k: i for i, k in enumerate(feasibility.BEHAVIOR_KEYS)}
    for r in rows:
        cov = float(r["coverage"]) if r["coverage"] is not None else None
        b = feasibility.behavior(r["behavior"])
        by_source.setdefault(r["source"], []).append(
            {
                "behavior": r["behavior"], "label": b.label, "observableSessions": r["observable_sessions"],
                "totalSessions": r["total_sessions"], "coverage": cov,
                "status": _status(cov, r["total_sessions"], rule["params"], b.source_detectability().get(r["source"])),
                "staticDetectability": b.source_detectability().get(r["source"]),
            }
        )
    cats_by_source: dict[str, list[dict]] = {}
    cat_order = {k: i for i, k in enumerate(feasibility.DATA_CATEGORY_KEYS)}
    for r in cat_rows:
        cats_by_source.setdefault(r["source"], []).append(
            _category_row(feasibility.data_category(r["category"]), r["source"], r["observable_sessions"], r["total_sessions"], rule["params"])
        )
    for src in sorted(by_source):
        items = sorted(by_source[src], key=lambda x: order[x["behavior"]])
        cats = sorted(cats_by_source.get(src, []), key=lambda x: cat_order[x["category"]])
        out["sources"].append({"source": src, "tasks": items[0]["totalSessions"] if items else 0, "behaviors": items, "dataCategories": cats})
    return out


def skills_for_subject(pools: Pools, user_id: int) -> dict:
    run_id = batch.latest_succeeded_run_id(pools)
    out = {
        "run": _run_header(pools, run_id),
        "installed": None,
        "installedNote": INSTALLED_NOTE,
        "calledNote": CALLED_NOTE,
        "skills": [],
    }
    if run_id is None:
        return out
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT source, skill_name, called_calls, attributed_msgs, mentioned_msgs FROM coach_skill_stat "
            "WHERE run_id = %s AND user_id = %s ORDER BY called_calls DESC, mentioned_msgs DESC, source, skill_name",
            (run_id, user_id),
        ).fetchall()
    out["skills"] = [
        {"source": r["source"], "skill": r["skill_name"], "called": r["called_calls"],
         "attributedMessages": r["attributed_msgs"], "mentioned": r["mentioned_msgs"]}
        for r in rows
    ]
    return out


def feasibility_overview(pools: Pools) -> dict:
    """管理員的『資料可行性矩陣』：靜態可偵測性＋最新批次的實際 coverage（跨使用者彙總，不含個人資料）。"""
    run_id = batch.latest_succeeded_run_id(pools)
    rule = batch.get_rule_set(pools)
    live: dict[tuple[str, str], tuple[int, int]] = {}
    live_cat: dict[tuple[str, str], tuple[int, int]] = {}
    tasks_by_source: dict[str, int] = {}
    users_by_source: dict[str, int] = {}
    if run_id is not None:
        with pools.write.connection() as conn:
            for r in dict_exec(
                conn,
                "SELECT source, behavior, sum(observable_sessions)::int AS obs, sum(total_sessions)::int AS total "
                "FROM coach_coverage WHERE run_id = %s GROUP BY source, behavior",
                (run_id,),
            ).fetchall():
                live[(r["source"], r["behavior"])] = (r["obs"], r["total"])
            for r in dict_exec(
                conn,
                "SELECT source, category, sum(observable_sessions)::int AS obs, sum(total_sessions)::int AS total "
                "FROM coach_data_coverage WHERE run_id = %s GROUP BY source, category",
                (run_id,),
            ).fetchall():
                live_cat[(r["source"], r["category"])] = (r["obs"], r["total"])
            for r in dict_exec(
                conn, "SELECT source, count(*)::int AS n, count(DISTINCT user_id)::int AS u FROM coach_task WHERE run_id = %s GROUP BY source",
                (run_id,),
            ).fetchall():
                tasks_by_source[r["source"]] = r["n"]
                users_by_source[r["source"]] = r["u"]
    behaviors = []
    for b in feasibility.BEHAVIORS:
        per_source = {}
        for src, det in b.source_detectability().items():
            obs, total = live.get((src, b.key), (0, tasks_by_source.get(src, 0)))
            per_source[src] = {
                "static": det, "observable": obs, "total": total,
                "coverage": round(obs / total, 4) if total else None,
            }
        behaviors.append({"key": b.key, "label": b.label, "level": b.level, "requires": list(b.requires), "note": b.note, "sources": per_source})
    data_categories = []
    computed_cats = {cat for (_src, cat) in live_cat}
    for c in feasibility.DATA_CATEGORIES:
        per_source = {}
        # 最新批次完全沒有這個類別的列＝該批次無法計算（例如 AgentMonitor 資料庫尚未升級），不可當成『沒觀察到』
        not_computed = run_id is not None and c.key not in computed_cats and bool(tasks_by_source)
        for src in feasibility.SOURCES:
            obs, total = live_cat.get((src, c.key), (0, tasks_by_source.get(src, 0)))
            row = _category_row(c, src, obs, total, rule["params"])
            if not_computed and row["status"] not in ("none", "unavailable"):
                row["status"] = "unavailable"
                row["note"] = (row["note"] + "；" if row["note"] else "") + "最新批次未計算此類別（AgentMonitor 資料庫尚未升級）"
            per_source[src] = row
        data_categories.append({"key": c.key, "label": c.label, "kind": c.kind, "note": c.note, "sources": per_source})
    return {
        "run": _run_header(pools, run_id),
        "params": rule["params"],
        "sources": list(feasibility.SOURCES),
        "tasksBySource": tasks_by_source,
        "usersBySource": users_by_source,
        "behaviors": behaviors,
        "dataCategories": data_categories,
        "legend": {"yes": "可偵測", "partial": "部分", "no": "不可"},
    }
