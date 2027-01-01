"""分析批次（FR-005）：建立批次、執行、寫入結果、排程。

設計重點
- 冪等與可重現：同一（期間, 規則版本）重跑，結果列與先前完全一致（分析是確定性的，見 analysis.py）；重跑成功後舊的成功批次會被標記 superseded 並清除其結果列，
  因此『目前結果』永遠是最新一次成功批次。不同規則版本的結果各自保留。
- 排程批次是滾動視窗，每次期間不同；為避免結果無限累積，新的成功排程批次會取代舊的成功排程批次（同規則版本）。
- 失敗不影響既有結果：所有結果寫入與狀態更新在同一個交易內，失敗則回復並把批次標為 failed（錯誤另存）。
- 同時只允許一個執行中的批次（避免重複負載）；程序重啟時，殘留的 running 批次視為中斷並標為 failed。
- 唯讀：只讀 public（唯讀池），結果只寫 web.coach_*（寫入池）；不影響 AgentMonitor 的寫入與既有查詢。
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from .. import pricing
from ..config import Settings
from ..db import Pools, dict_exec
from ..queries.scope import identity_key
from . import analysis, evidence as evidence_mod, profile as profile_mod, recommend as recommend_mod, scoring, skills as skills_mod
from .llm import Gateway

log = logging.getLogger("amw.coach")

#: 測試用：替換 LLM 用戶端工廠（tier, 設定）→ 用戶端；預設 None＝使用真實的 OpenAI 相容用戶端
LLM_CLIENT_FACTORY = None

STALE_RUNNING_HOURS = 2
SCHEDULE_RETRY_MINUTES = 60
DEFAULT_WINDOW_DAYS = 30


class RunInProgress(RuntimeError):
    """已有執行中的批次。"""


class NotFound(LookupError):
    pass


# ---------- 規則集與設定 ----------

def get_rule_set(pools: Pools, rule_set_id: int | None = None) -> dict:
    with pools.write.connection() as conn:
        row = dict_exec(
            conn,
            "SELECT id, version, name, params, rules, is_active, created_at FROM coach_rule_set "
            "WHERE (%(i)s::bigint IS NOT NULL AND id = %(i)s) OR (%(i)s::bigint IS NULL AND is_active) LIMIT 1",
            {"i": rule_set_id},
        ).fetchone()
    if row is None:
        raise NotFound("找不到規則集")
    return row


def list_rule_sets(pools: Pools) -> list[dict]:
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn, "SELECT id, version, name, params, is_active, created_by, created_at FROM coach_rule_set ORDER BY version DESC"
        ).fetchall()
    return [
        {"id": r["id"], "version": r["version"], "name": r["name"], "params": r["params"], "isActive": r["is_active"],
         "createdBy": r["created_by"], "createdAt": r["created_at"].isoformat()}
        for r in rows
    ]


DEFAULT_SCHEDULE = {"enabled": True, "hour": 3}


def get_schedule(pools: Pools) -> dict:
    with pools.write.connection() as conn:
        row = dict_exec(conn, "SELECT value FROM coach_setting WHERE key = 'schedule'").fetchone()
    return {**DEFAULT_SCHEDULE, **(row["value"] if row else {})}


def set_schedule(pools: Pools, enabled: bool, hour: int, updated_by: str) -> dict:
    value = {"enabled": bool(enabled), "hour": int(hour)}
    with pools.write.connection() as conn:
        conn.execute(
            "INSERT INTO coach_setting (key, value, updated_by) VALUES ('schedule', %s::jsonb, %s) "
            "ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now(), updated_by = excluded.updated_by",
            (json.dumps(value), updated_by),
        )
    return value


# ---------- 期間 ----------

def default_period(now: datetime, tz_name: str, days: int = DEFAULT_WINDOW_DAYS) -> tuple[datetime, datetime]:
    """近 days 天（含今天）：[今天 00:00 - (days-1) 天, 明天 00:00)，以指定時區的日界線切。"""
    tz = ZoneInfo(tz_name)
    local = now.astimezone(tz)
    start_today = datetime(local.year, local.month, local.day, tzinfo=tz)
    return (start_today - timedelta(days=days - 1)).astimezone(timezone.utc), (start_today + timedelta(days=1)).astimezone(timezone.utc)


# ---------- 批次生命週期 ----------

def fail_stale_runs(pools: Pools) -> int:
    """程序啟動時：沒有任何批次可能真的在跑，殘留的 running 一律視為中斷。"""
    with pools.write.connection() as conn:
        cur = conn.execute(
            "UPDATE coach_run SET status = 'failed', error = '批次中斷（程序重啟或異常結束）', finished_at = now() WHERE status = 'running'"
        )
        return cur.rowcount


def create_run(
    pools: Pools,
    *,
    trigger: str,
    triggered_by: str,
    period_from: datetime,
    period_to: datetime,
    rule_set_id: int | None = None,
    rerun_of: int | None = None,
) -> int:
    rule = get_rule_set(pools, rule_set_id)
    with pools.write.connection() as conn:
        # 逾時未結束的 running 視為殘留，先標記失敗，不擋新批次
        conn.execute(
            "UPDATE coach_run SET status = 'failed', error = '批次逾時未結束', finished_at = now() "
            "WHERE status = 'running' AND started_at < now() - make_interval(hours => %s)",
            (STALE_RUNNING_HOURS,),
        )
        row = conn.execute(
            "INSERT INTO coach_run (trigger, triggered_by, period_from, period_to, rule_set_id, rerun_of) "
            "SELECT %s, %s, %s, %s, %s, %s WHERE NOT EXISTS (SELECT 1 FROM coach_run WHERE status = 'running') RETURNING id",
            (trigger, triggered_by, period_from, period_to, rule["id"], rerun_of),
        ).fetchone()
    if row is None:
        raise RunInProgress("已有執行中的分析批次，請等它結束後再試")
    return row[0]


def _identity_map(pools: Pools) -> dict[str, int]:
    with pools.write.connection() as conn:
        rows = dict_exec(conn, "SELECT user_id, hostname, os_user FROM user_machine").fetchall()
    return {identity_key(r["hostname"], r["os_user"]): r["user_id"] for r in rows}


def execute_run(pools: Pools, run_id: int) -> dict:
    """執行已建立的批次。任何例外都會被記錄成 failed（不往外拋），回傳最終的批次摘要。"""
    t0 = time.perf_counter()
    try:
        with pools.write.connection() as conn:
            run = dict_exec(conn, "SELECT * FROM coach_run WHERE id = %s", (run_id,)).fetchone()
        if run is None:
            raise NotFound(f"找不到批次 {run_id}")
        result = analysis.analyze(pools, _identity_map(pools), run["period_from"], run["period_to"])
        rule_set = get_rule_set(pools, run["rule_set_id"])
        gw = Gateway(pools, run_id=run_id, client_factory=LLM_CLIENT_FACTORY)
        ev = evidence_mod.generate(pools, result.tasks, run["period_from"], run["period_to"], rule_set, gw)
        sc = scoring.compute(result.tasks, ev, rule_set.get("params"), result.as_of)
        prof = profile_mod.compute(result.tasks, ev, sc, rule_set.get("params"))
        costs = recommend_mod.load_costs(pools, run["period_from"], run["period_to"])
        recs = recommend_mod.compute(result.tasks, sc, prof, result.skills, costs, rule_set.get("params"), gw)
        skill_recs = skills_mod.recommend(result.tasks, sc, prof, recs, result.skills, ev.categories, rule_set.get("params"))
        ev.stats["llm"] = dict(gw.stats)   # 建議文字改寫也可能呼叫 LLM：以最終統計為準
        result.stats = {**result.stats, **ev.stats, "recommendations": sum(len(u.recs) for u in recs.values()), "skillRecommendations": sum(len(v["recs"]) for v in skill_recs.values()), "scoreFormula": scoring.FORMULA_VERSION, "metricFormula": scoring.METRIC_FORMULA_VERSION,
                        "scores": {"ok": sum(1 for x in sc.scores if x.status == "ok"), "insufficient": sum(1 for x in sc.scores if x.status != "ok")}}
        _persist(pools, run, result, ev, sc, prof, recs, skill_recs, int((time.perf_counter() - t0) * 1000))
    except Exception as e:  # noqa: BLE001 — 批次失敗必須記錄而不是讓排程執行緒死掉
        log.exception("coach run %s failed", run_id)
        with pools.write.connection() as conn:
            conn.execute(
                "UPDATE coach_run SET status = 'failed', error = %s, finished_at = now(), duration_ms = %s WHERE id = %s",
                (f"{type(e).__name__}: {e}"[:2000], int((time.perf_counter() - t0) * 1000), run_id),
            )
    return get_run(pools, run_id)


def _persist(pools: Pools, run: dict, result: analysis.AnalysisResult, ev: evidence_mod.EvidenceResult, sc: scoring.ScoringResult, prof: dict, recs: dict, skill_recs: dict, duration_ms: int) -> None:
    with pools.write.connection() as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.executemany(
                    "INSERT INTO coach_task (run_id, user_id, source, session_id, started_at, ended_at, user_turns, assistant_msgs, "
                    "assistant_text_msgs, tool_calls, file_tool_calls, f_user, f_multi, f_asst, f_tool, f_file, f_model, "
                    "task_category, category_confidence, last_role, active_seconds, primary_model, models_used) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                    [
                        (run["id"], t.user_id, t.source, t.session_id, t.started_at, t.ended_at, t.user_turns, t.assistant_msgs,
                         t.assistant_text_msgs, t.tool_calls, t.file_tool_calls, t.flags["f_user"], t.flags["f_multi"],
                         t.flags["f_asst"], t.flags["f_tool"], t.flags["f_file"], t.flags["f_model"],
                         *(ev.categories.get(t.session_id) or (None, None)), t.last_role, t.active_seconds, t.primary_model, t.models_used)
                        for t in result.tasks
                    ],
                )
                cur.executemany(
                    "INSERT INTO coach_coverage (run_id, user_id, source, behavior, observable_sessions, total_sessions, coverage, "
                    "evaluated_sessions, effective_mode) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                    [
                        (run["id"], uid, src, beh, obs, total, round(obs / total, 4) if total else None,
                         (ev.evaluated.get((uid, src, beh)) or {}).get("evaluated", 0),
                         evidence_mod.effective_mode((ev.evaluated.get((uid, src, beh)) or {}).get("modes") or {}))
                        for (uid, src, beh), (obs, total) in sorted(result.coverage.items())
                    ],
                )
                cur.executemany(
                    "INSERT INTO coach_data_coverage (run_id, user_id, source, category, observable_sessions, total_sessions, coverage) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s)",
                    [
                        (run["id"], uid, src, cat, obs, total, round(obs / total, 4) if total else None)
                        for (uid, src, cat), (obs, total) in sorted(result.data_coverage.items())
                    ],
                )
                cur.executemany(
                    "INSERT INTO coach_evidence (run_id, user_id, source, session_id, turn_id, message_id, tool_use_id, evidence_type, behavior, "
                    "observation, confidence, detector, rule_key, llm_call_id, ts) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) "
                    "ON CONFLICT DO NOTHING",
                    [
                        (run["id"], e.user_id, e.source, e.session_id, e.turn_id, e.message_id, e.tool_use_id, e.evidence_type, e.behavior,
                         e.observation, e.confidence, e.detector, e.rule_key, e.llm_call_id, e.ts)
                        for e in sorted(ev.rows, key=lambda r: (r.user_id, r.source, r.session_id, r.behavior, r.rule_key or "", r.message_id or 0, r.tool_use_id or ""))
                    ],
                )
                cur.executemany(
                    "INSERT INTO coach_skill_stat (run_id, user_id, source, skill_name, called_calls, attributed_msgs, mentioned_msgs) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s)",
                    [(run["id"], uid, src, name, c[0], c[1], c[2]) for (uid, src, name), c in sorted(result.skills.items())],
                )
            with conn.cursor() as cur2:
                cur2.executemany(
                    "INSERT INTO coach_task_eval (run_id, user_id, source, session_id, behavior, basis, present, max_confidence) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                    [(run["id"], e.user_id, e.source, e.session_id, e.behavior, e.basis, e.present, e.max_confidence) for e in sc.evals],
                )
                cur2.executemany(
                    "INSERT INTO coach_metric (run_id, user_id, source, metric, value, numerator, denominator, sample_n, formula_version, basis, reason) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                    [(run["id"], m.user_id, m.source, m.metric, m.value, m.numerator, m.denominator, m.sample_n, scoring.METRIC_FORMULA_VERSION, m.basis, m.reason)
                     for m in sc.metrics],
                )
                cur2.executemany(
                    "INSERT INTO coach_score (run_id, user_id, dimension, score, status, reason, tasks, evidence_count, coverage, components, formula_version, calibration) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s)",
                    [(run["id"], x.user_id, x.dimension, x.score, x.status, x.reason, x.tasks, x.evidence_count, x.coverage,
                      json.dumps(x.components, ensure_ascii=False, default=str), scoring.FORMULA_VERSION, scoring.CALIBRATION) for x in sc.scores],
                )
            with conn.cursor() as cur3:
                cur3.executemany(
                    "INSERT INTO coach_profile (run_id, user_id, tendencies, work_mode, maturity, strategy, formula_version, calibration) "
                    "VALUES (%s,%s,%s::jsonb,%s::jsonb,%s::jsonb,%s::jsonb,%s,%s)",
                    [(run["id"], uid, *(json.dumps(v[k], ensure_ascii=False, default=str) for k in ("tendencies", "workMode", "maturity", "strategy")),
                      profile_mod.PROFILE_FORMULA_VERSION, scoring.CALIBRATION) for uid, v in sorted(prof.items())],
                )
            _persist_recommendations(conn, run, recs)
            _persist_skill_recs(conn, run, skill_recs)
            # 取代舊的成功批次：同（期間, 規則版本）；排程批次再加上『同規則版本的舊排程批次』
            old = conn.execute(
                "SELECT id FROM coach_run WHERE status = 'succeeded' AND id <> %s AND rule_set_id = %s AND "
                "((period_from = %s AND period_to = %s) OR (%s = 'schedule' AND trigger = 'schedule'))",
                (run["id"], run["rule_set_id"], run["period_from"], run["period_to"], run["trigger"]),
            ).fetchall()
            old_ids = [r[0] for r in old]
            if old_ids:
                for tbl in ("coach_task", "coach_coverage", "coach_data_coverage", "coach_skill_stat", "coach_evidence", "coach_task_eval", "coach_metric", "coach_score", "coach_profile", "coach_recommendation", "coach_skill_recommendation"):
                    conn.execute(f"DELETE FROM {tbl} WHERE run_id = ANY(%s)", (old_ids,))
                conn.execute("UPDATE coach_run SET status = 'superseded' WHERE id = ANY(%s)", (old_ids,))
            conn.execute(
                "UPDATE coach_run SET status = 'succeeded', error = NULL, stats = %s::jsonb, finished_at = now(), duration_ms = %s WHERE id = %s",
                (json.dumps({**result.stats, "supersededRuns": len(old_ids)}), duration_ms, run["id"]),
            )


def _persist_recommendations(conn, run: dict, recs: dict) -> None:
    """寫入建議，並同步個人改善計畫：新建議 → 新增項目；仍觸發 → 更新文字與優先度（**不動使用者標記的狀態**）；不再觸發 → 停用（已完成的保留）。"""
    for uid, ur in sorted(recs.items()):
        for r in ur.recs:
            conn.execute(
                "INSERT INTO coach_recommendation (run_id, user_id, area, phase, priority, observation, judgement, action, evidence, confidence, basis, "
                "generated_by, llm_call_id, estimate, formula_version) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s,%s,%s::jsonb,%s)",
                (run["id"], uid, r.area, r.phase, r.priority, r.observation, r.judgement, r.action, json.dumps(r.evidence, ensure_ascii=False),
                 r.confidence, r.basis, r.generated_by, r.llm_call_id, json.dumps(r.estimate, ensure_ascii=False) if r.estimate else None,
                 recommend_mod.REC_FORMULA_VERSION),
            )
        conn.execute("UPDATE coach_profile SET not_evaluated = %s::jsonb WHERE run_id = %s AND user_id = %s",
                     (json.dumps(ur.not_evaluated, ensure_ascii=False), run["id"], uid))
        plan_id = conn.execute(
            "INSERT INTO coach_plan (user_id) VALUES (%s) ON CONFLICT (user_id) DO UPDATE SET updated_at = now() RETURNING id", (uid,)
        ).fetchone()[0]
        items = recommend_mod.plan_items(ur.recs)
        for it in items:
            conn.execute(
                "INSERT INTO coach_plan_item (plan_id, area, phase, title, action, priority, last_run_id) VALUES (%s,%s,%s,%s,%s,%s,%s) "
                "ON CONFLICT (plan_id, area) DO UPDATE SET phase = excluded.phase, title = excluded.title, action = excluded.action, "
                "priority = excluded.priority, active = true, last_run_id = excluded.last_run_id, updated_at = now()",
                (plan_id, it["area"], it["phase"], it["title"], it["action"], it["priority"], run["id"]),
            )
        conn.execute(
            "UPDATE coach_plan_item SET active = false, updated_at = now() WHERE plan_id = %s AND active AND NOT (area = ANY(%s))",
            (plan_id, [it["area"] for it in items]),
        )


def _persist_skill_recs(conn, run: dict, skill_recs: dict) -> None:
    for uid, v in sorted(skill_recs.items()):
        for r in v["recs"]:
            conn.execute(
                "INSERT INTO coach_skill_recommendation (run_id, user_id, skill_key, rank, priority, reason, area, evidence, confidence, basis, formula_version) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s)",
                (run["id"], uid, r.skill_key, r.rank, r.priority, r.reason, r.area, json.dumps(r.evidence, ensure_ascii=False, default=str), r.confidence, r.basis,
                 skills_mod.SKILL_FORMULA_VERSION),
            )


def run_analysis(
    pools: Pools,
    *,
    trigger: str,
    triggered_by: str,
    period_from: datetime,
    period_to: datetime,
    rule_set_id: int | None = None,
    rerun_of: int | None = None,
) -> dict:
    """建立並同步執行批次。已有執行中批次時拋 RunInProgress。"""
    run_id = create_run(
        pools, trigger=trigger, triggered_by=triggered_by, period_from=period_from, period_to=period_to,
        rule_set_id=rule_set_id, rerun_of=rerun_of,
    )
    return execute_run(pools, run_id)


# ---------- 查詢 ----------

def _run_json(r: dict) -> dict:
    return {
        "id": r["id"], "trigger": r["trigger"], "triggeredBy": r["triggered_by"],
        "periodFrom": r["period_from"].isoformat(), "periodTo": r["period_to"].isoformat(),
        "ruleSetId": r["rule_set_id"], "ruleVersion": r.get("rule_version"),
        "status": r["status"], "error": r["error"], "stats": r["stats"],
        "startedAt": r["started_at"].isoformat(), "finishedAt": r["finished_at"].isoformat() if r["finished_at"] else None,
        "durationMs": r["duration_ms"], "rerunOf": r["rerun_of"],
    }


_RUN_SELECT = "SELECT r.*, s.version AS rule_version FROM coach_run r JOIN coach_rule_set s ON s.id = r.rule_set_id"


def get_run(pools: Pools, run_id: int) -> dict:
    with pools.write.connection() as conn:
        row = dict_exec(conn, f"{_RUN_SELECT} WHERE r.id = %s", (run_id,)).fetchone()
    if row is None:
        raise NotFound("找不到此批次")
    return _run_json(row)


def list_runs(pools: Pools, limit: int = 50) -> list[dict]:
    with pools.write.connection() as conn:
        rows = dict_exec(conn, f"{_RUN_SELECT} ORDER BY r.started_at DESC, r.id DESC LIMIT %s", (limit,)).fetchall()
    return [_run_json(r) for r in rows]


def latest_succeeded_run_id(pools: Pools, rule_set_id: int | None = None) -> int | None:
    """『目前結果』使用的批次：最新一次成功批次（可限定規則版本，預設為啟用中的版本）。"""
    rule = get_rule_set(pools, rule_set_id)
    with pools.write.connection() as conn:
        row = conn.execute(
            "SELECT id FROM coach_run WHERE status = 'succeeded' AND trigger <> 'snapshot' AND rule_set_id = %s ORDER BY finished_at DESC, id DESC LIMIT 1",
            (rule["id"],),
        ).fetchone()
    return row[0] if row else None


def data_volume(pools: Pools) -> dict:
    """各 coach_* 表的筆數與大小（A6：持續保留，提供管理員觀察成長）。"""
    tables = ("coach_run", "coach_task", "coach_coverage", "coach_data_coverage", "coach_skill_stat", "coach_evidence", "coach_task_eval", "coach_metric", "coach_score", "coach_profile", "coach_recommendation", "coach_skill_recommendation", "coach_skill_draft", "coach_plan_item", "coach_feedback", "coach_review", "coach_llm_call", "coach_access_log", "coach_team_member")
    out = {}
    with pools.write.connection() as conn:
        for t in tables:
            n = conn.execute(f"SELECT count(*) FROM {t}").fetchone()[0]
            size = conn.execute("SELECT pg_total_relation_size(to_regclass(%s))", (t,)).fetchone()[0]
            out[t] = {"rows": n, "bytes": size}
    return out


# ---------- 排程 ----------

def scheduled_tick(pools: Pools, settings: Settings, now: datetime | None = None) -> int | None:
    """排程檢查一次：到了時間且今天尚未有成功／執行中的排程批次才執行。回傳執行的批次 id（未執行則 None）。"""
    now = now or datetime.now(timezone.utc)
    sched = get_schedule(pools)
    if not sched["enabled"]:
        return None
    tz = ZoneInfo(settings.default_timezone)
    local = now.astimezone(tz)
    if local.hour < int(sched["hour"]):
        return None
    day_start = datetime(local.year, local.month, local.day, tzinfo=tz).astimezone(timezone.utc)
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT status, started_at FROM coach_run WHERE trigger = 'schedule' AND started_at >= %s ORDER BY started_at DESC",
            (day_start,),
        ).fetchall()
    if any(r["status"] in ("running", "succeeded", "superseded") for r in rows):
        return None
    if rows and rows[0]["started_at"] > now - timedelta(minutes=SCHEDULE_RETRY_MINUTES):
        return None  # 今天失敗過：隔一段時間再重試，避免每分鐘重跑
    p_from, p_to = default_period(now, settings.default_timezone)
    try:
        run_id = create_run(pools, trigger="schedule", triggered_by="system", period_from=p_from, period_to=p_to)
    except RunInProgress:
        return None
    result = execute_run(pools, run_id)
    from . import ai_analysis  # 延後匯入：ai_analysis 依賴本模組

    ai_analysis.after_scheduled_batch(pools, settings, result)  # 『隨每日批次自動執行』AI 分析；失敗不影響批次
    return run_id


async def scheduler_loop(pools: Pools, settings: Settings, interval_seconds: int = 60) -> None:
    """背景排程：每 interval 秒檢查一次；工作放到執行緒，不阻塞事件迴圈。"""
    while True:
        try:
            await asyncio.to_thread(scheduled_tick, pools, settings)
            from . import snapshots  # 延後匯入：snapshots 依賴本模組

            await asyncio.to_thread(snapshots.snapshot_tick, pools, settings)
            # 指令／參數到期清除（AgentMonitor 掃描時也會清除）
            await asyncio.to_thread(pricing.purge_tick, pools, time.monotonic())
            from . import ai_analysis

            await asyncio.to_thread(ai_analysis.ai_analysis_tick, pools, settings)
        except Exception:  # noqa: BLE001
            log.exception("coach scheduler tick failed")
        await asyncio.sleep(interval_seconds)
