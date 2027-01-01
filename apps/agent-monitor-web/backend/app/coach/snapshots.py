"""月度快照（FR-501）：以專用批次分析整個日曆月，再把每位使用者的分數、指標、覆蓋與訊號固化到 coach_snapshot。

- 只對『已結束的月份』建立；資料期間以預設時區的月界線切。
- 快照一經建立不可修改（資料庫 trigger）；同（使用者, 月份, 規則版本）只留第一筆，重跑不會覆寫。
- 快照專用批次（trigger='snapshot'）不會成為「目前結果」：Dashboard 與個人畫面永遠使用最新的一般批次。
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from ..config import Settings
from ..db import Pools, dict_exec
from . import batch, profile, scoring

MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
INDICATORS = ("thinking", "planning", "execution", "verification", "collaboration")


class SnapshotError(ValueError):
    pass


def month_bounds(month: str, tz_name: str) -> tuple[datetime, datetime]:
    if not MONTH_RE.match(month or ""):
        raise SnapshotError("month 格式必須是 YYYY-MM")
    y, m = int(month[:4]), int(month[5:])
    tz = ZoneInfo(tz_name)
    start = datetime(y, m, 1, tzinfo=tz)
    end = datetime(y + (m == 12), 1 if m == 12 else m + 1, 1, tzinfo=tz)
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)


def previous_month(now: datetime, tz_name: str) -> str:
    local = now.astimezone(ZoneInfo(tz_name))
    first = datetime(local.year, local.month, 1, tzinfo=ZoneInfo(tz_name))
    prev = first - timedelta(days=1)
    return f"{prev.year:04d}-{prev.month:02d}"


def _comp(scores: dict, dim: str, behavior: str) -> dict | None:
    s = scores.get(dim)
    return next((c for c in ((s or {}).get("components") or []) if isinstance(c, dict) and c.get("behavior") == behavior), None)


def build_indicators(scores: dict) -> dict:
    """FR-502 五項：Thinking＝思考維度；Planning＝任務規劃子分數；Execution＝工作維度；Verification＝結果驗證子分數；Collaboration＝協作維度。"""
    def dim(key):
        s = scores.get(key)
        if not s:
            return {"value": None, "status": "none", "coverage": None, "n": 0, "reason": "沒有資料"}
        return {"value": s["score"], "status": s["status"], "coverage": s["coverage"], "n": s["tasks"], "reason": s["reason"]}

    def comp(d, b):
        c = _comp(scores, d, b)
        if not c or not c.get("usedInScore") or c.get("subScore") is None:
            return {"value": None, "status": "insufficient", "coverage": (c or {}).get("coverage"), "n": round((c or {}).get("weight") or 0), "reason": (c or {}).get("reason") or "沒有可靠評估"}
        return {"value": c["subScore"], "status": "ok", "coverage": c["coverage"], "n": round(c["weight"]), "reason": None}

    return {"thinking": dim("thinking"), "planning": comp("working", "task_planning"), "execution": dim("working"),
            "verification": comp("working", "result_verification"), "collaboration": dim("collaboration")}


def build_signals(metrics: dict, scores: dict, source_tasks: dict[str, int], skill_distinct: int, strategy: dict) -> dict:
    skill = _comp(scores, "collaboration", "skill_invocation")
    rework = metrics.get(("all", "rework_rate"))
    return {
        "reworkRate": float(rework["value"]) if rework and rework["value"] is not None else None,
        "skillRate": skill["rate"] if skill and skill.get("usedInScore") else None,
        "skillDistinctCalled": skill_distinct,
        "agentsUsed": sum(1 for n in source_tasks.values() if n >= 3),
        "crossAgentTransitions": sum((strategy.get("crossAgentTransitions") or {}).values()) if strategy else 0,
        "avgIterations": float(metrics[("all", "avg_iterations")]["value"]) if ("all", "avg_iterations") in metrics and metrics[("all", "avg_iterations")]["value"] is not None else None,
        "taskCompletion": float(metrics[("all", "task_completion")]["value"]) if ("all", "task_completion") in metrics and metrics[("all", "task_completion")]["value"] is not None else None,
    }


def _snapshot_rows(pools: Pools, run: dict, rule: dict, created_by: str) -> list[tuple]:
    rows: list[tuple] = []
    with pools.write.connection() as conn:
        users = [r[0] for r in conn.execute("SELECT DISTINCT user_id FROM coach_task WHERE run_id = %s ORDER BY 1", (run["id"],)).fetchall()]
        for uid in users:
            sc = {r["dimension"]: {"score": float(r["score"]) if r["score"] is not None else None, "status": r["status"], "reason": r["reason"], "tasks": r["tasks"],
                                   "coverage": float(r["coverage"]) if r["coverage"] is not None else None, "components": r["components"]}
                  for r in dict_exec(conn, "SELECT dimension, score, status, reason, tasks, coverage, components FROM coach_score WHERE run_id = %s AND user_id = %s", (run["id"], uid))}
            mets = {(m["source"], m["metric"]): {"value": float(m["value"]) if m["value"] is not None else None, "sampleN": m["sample_n"], "basis": m["basis"], "reason": m["reason"]}
                    for m in dict_exec(conn, "SELECT source, metric, value, sample_n, basis, reason FROM coach_metric WHERE run_id = %s AND user_id = %s", (run["id"], uid))}
            src = {r["source"]: r["n"] for r in dict_exec(conn, "SELECT source, count(*)::int AS n FROM coach_task WHERE run_id = %s AND user_id = %s GROUP BY source", (run["id"], uid))}
            distinct = conn.execute("SELECT count(DISTINCT skill_name) FROM coach_skill_stat WHERE run_id = %s AND user_id = %s AND called_calls > 0", (run["id"], uid)).fetchone()[0]
            pr = dict_exec(conn, "SELECT strategy FROM coach_profile WHERE run_id = %s AND user_id = %s", (run["id"], uid)).fetchone()
            signals = build_signals(mets, sc, src, distinct, pr["strategy"] if pr else {})
            rows.append((
                uid, run["_month"], rule["version"], rule.get("checksum"), run["id"], run["periodFrom"], run["periodTo"],
                json.dumps({"score": scoring.FORMULA_VERSION, "metric": scoring.METRIC_FORMULA_VERSION, "profile": profile.PROFILE_FORMULA_VERSION}),
                sum(src.values()), json.dumps(sc, ensure_ascii=False), json.dumps({f"{k[0]}:{k[1]}": v for k, v in mets.items()}, ensure_ascii=False),
                json.dumps(build_indicators(sc), ensure_ascii=False), json.dumps(signals, ensure_ascii=False), scoring.CALIBRATION, created_by,
            ))
    return rows


def create_for_month(pools: Pools, settings: Settings, month: str, created_by: str, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    start, end = month_bounds(month, settings.default_timezone)
    if end > now:
        raise SnapshotError("只能對已結束的月份建立快照（本月與未來的月份資料尚未完整）")
    rule = batch.get_rule_set(pools)
    run = batch.run_analysis(pools, trigger="snapshot", triggered_by=created_by, period_from=start, period_to=end, rule_set_id=rule["id"])
    if run["status"] != "succeeded":
        raise SnapshotError(f"快照批次失敗：{run['error']}")
    run["_month"] = month
    rows = _snapshot_rows(pools, run, rule, created_by)
    created = 0
    with pools.write.connection() as conn:
        for r in rows:
            cur = conn.execute(
                "INSERT INTO coach_snapshot (user_id, month, rule_version, rule_checksum, run_id, period_from, period_to, formula_versions, tasks, scores, metrics, indicators, "
                "signals, calibration, created_by) VALUES (%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s::jsonb,%s::jsonb,%s::jsonb,%s::jsonb,%s,%s) "
                "ON CONFLICT (user_id, month, rule_version) DO NOTHING", r)
            created += cur.rowcount
    return {"month": month, "ruleVersion": rule["version"], "runId": run["id"], "users": len(rows), "created": created, "skippedExisting": len(rows) - created}


def _last_attempt(pools: Pools) -> dict:
    with pools.write.connection() as conn:
        row = dict_exec(conn, "SELECT value FROM coach_setting WHERE key = 'snapshot_last'").fetchone()
    return row["value"] if row else {}


def _mark_attempt(pools: Pools, month: str, rule_version: int, outcome: str) -> None:
    with pools.write.connection() as conn:
        conn.execute(
            "INSERT INTO coach_setting (key, value, updated_by) VALUES ('snapshot_last', %s::jsonb, 'system') "
            "ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()", (json.dumps({"month": month, "ruleVersion": rule_version, "outcome": outcome}),))


def snapshot_due(pools: Pools, settings: Settings, now: datetime | None = None) -> str | None:
    """排程用：上個月（已結束）在啟用中的規則版本下還沒有快照、也還沒嘗試過 → 回傳該月份。
    嘗試過（即使當月沒有資料或批次失敗）就不再自動重試，避免每分鐘重跑；需要時由管理員手動建立。"""
    now = now or datetime.now(timezone.utc)
    month = previous_month(now, settings.default_timezone)
    rule = batch.get_rule_set(pools)
    with pools.write.connection() as conn:
        done = conn.execute("SELECT 1 FROM coach_snapshot WHERE month = %s AND rule_version = %s LIMIT 1", (month, rule["version"])).fetchone()
        any_run = conn.execute("SELECT 1 FROM coach_run WHERE status IN ('succeeded','superseded') LIMIT 1").fetchone()
    last = _last_attempt(pools)
    if done or not any_run or (last.get("month") == month and last.get("ruleVersion") == rule["version"]):
        return None
    return month


def snapshot_tick(pools: Pools, settings: Settings, now: datetime | None = None) -> dict | None:
    month = snapshot_due(pools, settings, now)
    if month is None:
        return None
    rule_version = batch.get_rule_set(pools)["version"]
    try:
        out = create_for_month(pools, settings, month, "system", now)
    except batch.RunInProgress:
        return None            # 有別的批次在跑：下次再試
    except SnapshotError:
        _mark_attempt(pools, month, rule_version, "failed")
        return None
    _mark_attempt(pools, month, rule_version, "ok")
    return out


def list_months(pools: Pools) -> list[dict]:
    with pools.write.connection() as conn:
        rows = dict_exec(conn, "SELECT month, rule_version, count(*)::int AS users, min(created_at) AS created_at, min(created_by) AS created_by FROM coach_snapshot GROUP BY month, rule_version ORDER BY month DESC, rule_version DESC").fetchall()
    return [{"month": r["month"], "ruleVersion": r["rule_version"], "users": r["users"], "createdAt": r["created_at"].isoformat(), "createdBy": r["created_by"]} for r in rows]
