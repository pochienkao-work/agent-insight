"""MVP 成功指標（spec §9／PLAN2 §9）的量測。

這是『依目前資料與環境的量測』，**不是正式試行的驗收結果**：沒有真實使用者試行、沒有真實 LLM 時，語意類 KPI 無法達標，系統如實回報。
分母原則：只計可辨識格式且有資料支持的樣本，資料缺失不算成功（也不算失敗），並在 note 明載。
"""
from __future__ import annotations

from ..db import Pools, dict_exec
from . import batch, feasibility

TARGETS = {"agents": 3, "parse_rate": 0.95, "traceability": 0.95, "recs_per_user": 3, "skill_recs_per_user": 3, "drafts_per_user": 1}


def _k(key, label, target, actual, met, denominator, note):
    return {"key": key, "label": label, "target": target, "actual": actual, "met": met, "denominator": denominator, "note": note}


def measure(pools: Pools) -> dict:
    run_id = batch.latest_succeeded_run_id(pools)
    if run_id is None:
        return {"run": None, "kpis": [], "note": "尚未執行過分析批次。"}
    run = batch.get_run(pools, run_id)
    with pools.write.connection() as conn:
        tasks = conn.execute("SELECT count(*) FROM coach_task WHERE run_id = %s", (run_id,)).fetchone()[0]
        sources = [r[0] for r in conn.execute("SELECT DISTINCT source FROM coach_task WHERE run_id = %s ORDER BY 1", (run_id,)).fetchall()]
        users = [r[0] for r in conn.execute("SELECT DISTINCT user_id FROM coach_task WHERE run_id = %s ORDER BY 1", (run_id,)).fetchall()]
        n = len(users)
        prof = conn.execute("SELECT count(DISTINCT user_id) FROM coach_profile WHERE run_id = %s AND user_id = ANY(%s)", (run_id, users)).fetchone()[0]
        full_scores = conn.execute("SELECT count(*) FROM (SELECT user_id FROM coach_score WHERE run_id = %s AND user_id = ANY(%s) GROUP BY user_id HAVING count(*) = 4 AND bool_and(coverage IS NOT NULL OR dimension = 'overall')) x", (run_id, users)).fetchone()[0]
        recs = {r["user_id"]: r["n"] for r in dict_exec(conn, "SELECT user_id, count(*)::int AS n FROM coach_recommendation WHERE run_id = %s GROUP BY user_id", (run_id,))}
        srecs = {r["user_id"]: r["n"] for r in dict_exec(conn, "SELECT user_id, count(*)::int AS n FROM coach_skill_recommendation WHERE run_id = %s GROUP BY user_id", (run_id,))}
        drafts = {r["user_id"] for r in dict_exec(conn, "SELECT DISTINCT user_id FROM coach_skill_draft WHERE user_id = ANY(%s)", (users,))}
        ev_total, ev_trace = conn.execute(
            "SELECT count(*), count(*) FILTER (WHERE (e.message_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.message m WHERE m.id = e.message_id)) "
            "OR (e.tool_use_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.tool_call t WHERE t.tool_use_id = e.tool_use_id)) "
            "OR (e.evidence_type = 'session_pattern' AND EXISTS (SELECT 1 FROM public.session s WHERE s.session_id = e.session_id))) "
            "FROM coach_evidence e WHERE e.run_id = %s", (run_id,)).fetchone()
        trial = conn.execute("SELECT count(DISTINCT r.subject_user_id) FROM coach_report r JOIN app_user u ON u.id = r.subject_user_id AND u.account = r.generated_by WHERE r.type = 'individual'").fetchone()[0]
    excluded = int(run["stats"].get("excludedNoUserText") or 0)
    parse = tasks / (tasks + excluded) if tasks + excluded else None
    with_3 = sum(1 for u in users if recs.get(u, 0) >= TARGETS["recs_per_user"])
    with_s3 = sum(1 for u in users if srecs.get(u, 0) >= TARGETS["skill_recs_per_user"])
    with_d = sum(1 for u in users if u in drafts)
    kpis = [
        _k("agents", "支援的 Agent 來源（有任務資料）", TARGETS["agents"], len(sources), len(sources) >= TARGETS["agents"], None, "、".join(sources) or "—"),
        _k("parse_rate", "可解析 Session（有使用者文字）占比", TARGETS["parse_rate"], round(parse, 4) if parse is not None else None, parse is not None and parse >= TARGETS["parse_rate"], tasks + excluded,
           "分母＝期間內可辨識的 session（排除沒有使用者文字者 " + str(excluded) + " 個）；無法逐行計算解析失敗，這是以 session 為單位的近似"),
        _k("traceability", "證據可追溯率（來源訊息／工具呼叫／session 確實存在）", TARGETS["traceability"], round(ev_trace / ev_total, 4) if ev_total else None, bool(ev_total) and ev_trace / ev_total >= TARGETS["traceability"], ev_total,
           "分母＝本批次的證據筆數；沒有證據時不評估"),
        _k("behavior_analysis", "完成行為分析（有輪廓）的使用者", "100%", f"{prof}/{n}", n > 0 and prof == n, n, "分母＝有任務資料的使用者"),
        _k("assessment", "能力評估與覆蓋率呈現（四項分數齊全）", "100%", f"{full_scores}/{n}", n > 0 and full_scores == n, n, "資料不足也算『呈現』，但必須有狀態與覆蓋率"),
        _k("recommendations", f"每人個人化改善建議 ≥{TARGETS['recs_per_user']} 項", f"≥{TARGETS['recs_per_user']}", f"{with_3}/{n}", n > 0 and with_3 == n, n,
           "語意類建議（規劃／拆解／驗證）需要可用的 LLM；沒有時依設計不下結論，因此可能不達標"),
        _k("skill_recs", f"每人 Skill 推薦 ≥{TARGETS['skill_recs_per_user']} 項", f"≥{TARGETS['skill_recs_per_user']}", f"{with_s3}/{n}", n > 0 and with_s3 == n, n, "無證據不推薦；已在使用類似 Skill 者不重複推薦"),
        _k("skill_drafts", f"每人 Skill 草稿 ≥{TARGETS['drafts_per_user']} 份", f"≥{TARGETS['drafts_per_user']}", f"{with_d}/{n}", n > 0 and with_d == n, n, "草稿由使用者自行產生並審核"),
        _k("trial", "完成使用者試行（自己產生過個人報告的人數）", "4", trial, trial >= 4, None, "僅代表有人實際使用；**不是**正式試行與人工抽樣評價（第⑥點）的結果"),
    ]
    return {"run": run, "kpis": kpis, "users": n, "note": "這是依目前資料與環境的量測，不是正式試行的驗收結果；未達標項目不代表系統錯誤，請對照各項 note。"}
