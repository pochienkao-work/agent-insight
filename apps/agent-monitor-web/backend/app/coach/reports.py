"""Dashboard 與報告（FR-401～405）的資料組裝與轉換。

- 個人報告／Dashboard：本人與管理員；Team／Organization：只有彙總，**不含個別使用者**。
- **小樣本保護**：Team／Organization 有資料的人數 < min_team_size（預設 3）時，只顯示人數與說明，不顯示任何彙總值；
  分布中人數 < 2 的格子顯示『少於 2』，避免從分布反推個人。
- 報告是產製當下的快照（content 全量保存）；同一批次、同一對象重製，content_hash 相同（排除產製時間）。
- 匯出：json／md／html（列印友善，A4）；html 一律跳脫。
"""
from __future__ import annotations

import hashlib
import html
import json
from datetime import date, datetime, timezone
from statistics import mean, median

from ..db import Pools, dict_exec
from . import batch, feasibility, profile, queries, recommend, scoring, skills, trends
from .identity import subject_code
from .scoring import DIMENSION_LABEL, DISCLAIMER

REPORT_FORMULA_VERSION = "rp1"
MIN_TEAM_SIZE = 3
MIN_CELL = 2
SUPPRESSED_TEXT = "少於 2"
DIMS = ("thinking", "working", "collaboration", "overall")
EVOLUTION_NONE = {"available": False, "message": "尚無歷史快照（月度快照於成長趨勢功能啟用後才會累積）"}


def _iso(v):
    return v.isoformat() if hasattr(v, "isoformat") else v


def formula_versions() -> dict:
    return {"score": scoring.FORMULA_VERSION, "metric": scoring.METRIC_FORMULA_VERSION, "profile": profile.PROFILE_FORMULA_VERSION,
            "recommendation": recommend.REC_FORMULA_VERSION, "skill": skills.SKILL_FORMULA_VERSION, "report": REPORT_FORMULA_VERSION}


def content_hash(content: dict) -> str:
    c = json.loads(json.dumps(content, ensure_ascii=False, default=str))
    c.get("meta", {}).pop("generatedAt", None)
    return hashlib.sha256(json.dumps(c, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()


def _meta(pools: Pools, settings, rtype: str, run: dict | None, generated_by: str) -> dict:
    return {
        "type": rtype, "generatedAt": datetime.now(timezone.utc).isoformat(), "generatedBy": generated_by,
        "simulated": bool(settings.coach_simulated),
        "period": {"from": run["periodFrom"], "to": run["periodTo"]} if run else None,
        "run": {"id": run["id"], "startedAt": run["startedAt"], "trigger": run["trigger"]} if run else None,
        "ruleVersion": run["ruleVersion"] if run else None, "formulaVersions": formula_versions(),
        "calibration": scoring.CALIBRATION, "disclaimer": DISCLAIMER,
        "reproducibility": "同一批次、同一對象重新產製，內容（不含產製時間）完全一致。",
    }


# ------------------------------------------------------------------ 個人

def individual_content(pools: Pools, settings, subject_user_id: int, generated_by: str) -> dict:
    run_id = batch.latest_succeeded_run_id(pools)
    run = batch.get_run(pools, run_id) if run_id is not None else None
    secret = settings.secret_key
    content: dict = {"meta": _meta(pools, settings, "individual", run, generated_by), "subjectCode": subject_code(secret, subject_user_id),
                     "hasData": False, "scores": [], "metrics": [], "profile": None, "recommendations": [], "notEvaluated": [], "plan": None,
                     "skills": {"roadmap": [], "stats": []}, "evidence": {"total": 0, "byBehavior": []}, "coverage": None, "evolution": EVOLUTION_NONE}
    if run_id is None:
        content["note"] = "尚未執行過分析批次，沒有內容。"
        return content
    with pools.write.connection() as conn:
        tasks = conn.execute("SELECT count(*) FROM coach_task WHERE run_id = %s AND user_id = %s", (run_id, subject_user_id)).fetchone()[0]
        if tasks == 0:
            content["note"] = "這位使用者在此批次沒有可分析的任務（未對應電腦帳號，或期間內沒有資料）。"
            return content
        content["hasData"] = True
        content["tasks"] = tasks
        sc = dict_exec(conn, "SELECT dimension, score, status, reason, tasks, evidence_count, coverage, components, calibration FROM coach_score WHERE run_id = %s AND user_id = %s", (run_id, subject_user_id)).fetchall()
        content["scores"] = sorted(
            [{"dimension": r["dimension"], "label": DIMENSION_LABEL[r["dimension"]], "score": float(r["score"]) if r["score"] is not None else None, "status": r["status"],
              "reason": r["reason"], "tasks": r["tasks"], "evidenceCount": r["evidence_count"], "coverage": float(r["coverage"]) if r["coverage"] is not None else None,
              "components": [{k: c.get(k) for k in ("behavior", "class", "rate", "target", "subScore", "usedInScore", "status", "reason", "presentTasks", "weight", "coverage")} for c in (r["components"] or []) if "behavior" in c],
              "calibration": r["calibration"]} for r in sc], key=lambda x: DIMS.index(x["dimension"]))
        content["metrics"] = [
            {"source": m["source"], "metric": m["metric"], "value": float(m["value"]) if m["value"] is not None else None, "sampleN": m["sample_n"], "basis": m["basis"], "reason": m["reason"]}
            for m in dict_exec(conn, "SELECT source, metric, value, sample_n, basis, reason FROM coach_metric WHERE run_id = %s AND user_id = %s ORDER BY (source <> 'all'), source, metric", (run_id, subject_user_id))]
        pr = dict_exec(conn, "SELECT tendencies, work_mode, maturity, strategy, not_evaluated FROM coach_profile WHERE run_id = %s AND user_id = %s", (run_id, subject_user_id)).fetchone()
        if pr:
            content["profile"] = {
                "tendencies": [{"key": t["key"], "label": t["label"], "level": t["level"], "status": t["status"], "reason": t["reason"],
                                "statement": t.get("statement")} for t in pr["tendencies"]],
                "workMode": pr["work_mode"], "maturity": {k: v for k, v in pr["maturity"].items() if k not in ("thresholds",)},
                "strategy": {k: v for k, v in pr["strategy"].items() if k not in ("repeatedDelegation",)} | {"repeatedDelegationPairs": (pr["strategy"].get("repeatedDelegation") or {}).get("pairs", 0)},
            }
            content["notEvaluated"] = pr["not_evaluated"]
        recs = dict_exec(conn, "SELECT area, phase, priority, observation, judgement, action, confidence, basis, generated_by, estimate FROM coach_recommendation WHERE run_id = %s AND user_id = %s "
                               "ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, confidence DESC, area", (run_id, subject_user_id)).fetchall()
        content["recommendations"] = [{"area": r["area"], "label": recommend.AREA_LABEL[r["area"]], "phase": r["phase"], "phaseLabel": recommend.PHASE_LABEL[r["phase"]], "priority": r["priority"],
                                       "observation": r["observation"], "judgement": r["judgement"], "action": r["action"], "confidence": float(r["confidence"]), "basis": r["basis"],
                                       "estimate": r["estimate"]} for r in recs]
        items = dict_exec(conn, "SELECT i.area, i.phase, i.title, i.priority, i.status, i.active FROM coach_plan_item i JOIN coach_plan p ON p.id = i.plan_id WHERE p.user_id = %s ORDER BY i.phase, i.area", (subject_user_id,)).fetchall()
        content["plan"] = {"items": [{"area": i["area"], "phase": i["phase"], "title": i["title"], "priority": i["priority"], "status": i["status"], "active": i["active"]} for i in items],
                           "done": sum(1 for i in items if i["status"] == "done"), "total": sum(1 for i in items if i["active"] or i["status"] == "done")}
        sk = dict_exec(conn, "SELECT skill_key, rank, priority, reason, confidence FROM coach_skill_recommendation WHERE run_id = %s AND user_id = %s ORDER BY rank", (run_id, subject_user_id)).fetchall()
        content["skills"]["roadmap"] = [{"rank": r["rank"], "skillKey": r["skill_key"], "name": skills.CATALOG_BY_KEY[r["skill_key"]].name, "priority": r["priority"], "reason": r["reason"], "confidence": float(r["confidence"])} for r in sk]
        content["skills"]["stats"] = queries.skills_for_subject(pools, subject_user_id)["skills"]
        ev = dict_exec(conn, "SELECT behavior, detector, count(*)::int AS n, round(avg(confidence)::numeric, 3)::float AS c FROM coach_evidence WHERE run_id = %s AND user_id = %s GROUP BY behavior, detector ORDER BY behavior, detector", (run_id, subject_user_id)).fetchall()
        content["evidence"] = {"total": sum(r["n"] for r in ev), "byBehavior": [{"behavior": r["behavior"], "label": feasibility.behavior(r["behavior"]).label, "detector": r["detector"], "count": r["n"], "avgConfidence": r["c"]} for r in ev]}
    cov = queries.coverage_for_subject(pools, subject_user_id)
    content["coverage"] = {"params": cov["params"], "sources": [
        {"source": s["source"], "tasks": s["tasks"],
         "dataCategories": [{"category": d["category"], "label": d["label"], "kind": d["kind"], "coverage": d["coverage"], "status": d["status"], "static": d["staticDetectability"], "observable": d["observableSessions"], "total": d["totalSessions"]} for d in s.get("dataCategories", [])],
         "behaviors": [{"behavior": b["behavior"], "label": b["label"], "coverage": b["coverage"], "status": b["status"], "static": b["staticDetectability"]} for b in s["behaviors"]]}
        for s in cov["sources"]]}
    content["evolution"] = trends.trend(pools, subject_user_id)
    return content


# ------------------------------------------------------------------ Dashboard（個人）

def dashboard_from_report(c: dict) -> dict:
    """八大區塊（FR-401）。每個區塊都帶資料期間與 coverage / 資料不足說明；模擬資料明確標示。"""
    meta = c["meta"]
    sc = {s["dimension"]: s for s in c["scores"]}
    period = meta["period"]

    def block(key, title, body, coverage=None, insufficient=None):
        return {"key": key, "title": title, "period": period, "coverage": coverage, "insufficient": insufficient, **body}

    def dim(key, title):
        s = sc.get(key)
        if not s:
            return block(key, title, {"score": None, "status": "none", "components": []}, None, "沒有資料")
        return block(key, title, {"score": s["score"], "status": s["status"], "tasks": s["tasks"], "evidenceCount": s["evidenceCount"],
                                  "components": [x for x in s["components"] if x.get("subScore") is not None or x.get("reason")], "calibration": s["calibration"]},
                     s["coverage"], s["reason"] if s["status"] != "ok" else None)

    ov, maturity = sc.get("overall"), (c["profile"] or {}).get("maturity")
    blocks = [
        block("collaboration_score", "AI 協作總覽", {"overall": ov["score"] if ov else None, "status": ov["status"] if ov else "none", "maturity": maturity,
              "workMode": (c["profile"] or {}).get("workMode"), "tendencies": (c["profile"] or {}).get("tendencies", [])}, None,
              (ov or {}).get("reason") if (not ov or ov["status"] != "ok") else None),
        dim("thinking", "Thinking Pattern（思考模式）"), dim("working", "Working Pattern（工作模式）"),
        block("agent_collaboration", "Agent Collaboration", {"score": (sc.get("collaboration") or {}).get("score"), "status": (sc.get("collaboration") or {}).get("status", "none"),
              "components": (sc.get("collaboration") or {}).get("components", []), "strategy": (c["profile"] or {}).get("strategy")}, (sc.get("collaboration") or {}).get("coverage"),
              (sc.get("collaboration") or {}).get("reason") if (sc.get("collaboration") or {}).get("status") != "ok" else None),
        block("improvement_coach", "AI Improvement Coach", {"top": c["recommendations"][:3], "planProgress": {"done": (c["plan"] or {}).get("done", 0), "total": (c["plan"] or {}).get("total", 0)},
              "notEvaluated": c["notEvaluated"], "skillRoadmap": c["skills"]["roadmap"][:3]}, None, None if c["recommendations"] else "目前沒有可提出的建議（或資料不足以下結論）"),
        block("behavior_evolution", "Behavior Evolution", dict(c["evolution"]), None, c["evolution"]["message"] if not c["evolution"].get("available") else None),
        block("evidence_explorer", "Evidence Explorer", {"total": c["evidence"]["total"], "byBehavior": c["evidence"]["byBehavior"], "link": "/coach/evidence"}, None,
              None if c["evidence"]["total"] else "沒有證據"),
        block("observability_coverage", "Observability Coverage", {"sources": (c["coverage"] or {}).get("sources", []), "params": (c["coverage"] or {}).get("params"),
              "dimensionCoverage": {d: (sc.get(d) or {}).get("coverage") for d in ("thinking", "working", "collaboration")}}, None, None),
    ]
    return {"subjectCode": c["subjectCode"], "meta": {k: meta[k] for k in ("simulated", "period", "run", "ruleVersion", "formulaVersions", "calibration", "disclaimer")},
            "hasData": c["hasData"], "note": c.get("note"), "blocks": blocks}


# ------------------------------------------------------------------ Team／Organization（彙總）

def _min_team(pools: Pools) -> int:
    try:
        return int(batch.get_rule_set(pools)["params"].get("min_team_size", MIN_TEAM_SIZE))
    except Exception:  # noqa: BLE001
        return MIN_TEAM_SIZE


def _cell(n: int):
    return n if n >= MIN_CELL else SUPPRESSED_TEXT


def aggregate(pools: Pools, user_ids: list[int], run_id: int | None) -> dict:
    """對一組使用者的彙總。呼叫端負責決定『人數不足』（見 build_group）。"""
    out: dict = {"members": len(user_ids), "withData": 0, "suppressed": False}
    if run_id is None or not user_ids:
        return out
    with pools.write.connection() as conn:
        have = [r[0] for r in conn.execute("SELECT DISTINCT user_id FROM coach_task WHERE run_id = %s AND user_id = ANY(%s)", (run_id, user_ids)).fetchall()]
        out["withData"] = len(have)
        if not have:
            return out
        sc = dict_exec(conn, "SELECT user_id, dimension, score, status, coverage FROM coach_score WHERE run_id = %s AND user_id = ANY(%s)", (run_id, have)).fetchall()
        mat = dict_exec(conn, "SELECT user_id, maturity, tendencies FROM coach_profile WHERE run_id = %s AND user_id = ANY(%s)", (run_id, have)).fetchall()
        rec = dict_exec(conn, "SELECT area, count(DISTINCT user_id)::int AS n FROM coach_recommendation WHERE run_id = %s AND user_id = ANY(%s) GROUP BY area", (run_id, have)).fetchall()
        src = dict_exec(conn, "SELECT source, count(*)::int AS n FROM coach_task WHERE run_id = %s AND user_id = ANY(%s) GROUP BY source ORDER BY source", (run_id, have)).fetchall()
    dims = {}
    for d in DIMS:
        ok = [float(r["score"]) for r in sc if r["dimension"] == d and r["status"] == "ok"]
        covs = [float(r["coverage"]) for r in sc if r["dimension"] == d and r["coverage"] is not None]
        bins = {"0–39": 0, "40–59": 0, "60–74": 0, "75–100": 0}
        for v in ok:
            bins["0–39" if v < 40 else "40–59" if v < 60 else "60–74" if v < 75 else "75–100"] += 1
        dims[d] = {"label": DIMENSION_LABEL[d], "scored": len(ok), "insufficient": len(have) - len(ok), "mean": round(mean(ok), 1) if ok else None,
                   "median": round(median(ok), 1) if ok else None, "distribution": {k: _cell(v) for k, v in bins.items()},
                   "meanCoverage": round(mean(covs), 3) if covs else None}
    levels: dict[str, int] = {}
    for r in mat:
        m = r["maturity"]
        levels[m["level"] if m.get("status") == "ok" else "不評等"] = levels.get(m["level"] if m.get("status") == "ok" else "不評等", 0) + 1
    tend: dict[str, dict[str, int]] = {}
    for r in mat:
        for t in r["tendencies"]:
            lv = t["level"] or "資料不足"
            tend.setdefault(t["label"], {})
            tend[t["label"]][lv] = tend[t["label"]].get(lv, 0) + 1
    out.update({
        "dimensions": dims, "maturity": {k: _cell(v) for k, v in sorted(levels.items())},
        "tendencies": {label: {k: _cell(v) for k, v in sorted(cnt.items())} for label, cnt in sorted(tend.items())},
        "recommendationAreas": [{"area": r["area"], "label": recommend.AREA_LABEL[r["area"]], "members": _cell(r["n"])} for r in sorted(rec, key=lambda r: r["area"])],
        "tasksBySource": {r["source"]: r["n"] for r in src},
    })
    return out


def group_content(pools: Pools, settings, rtype: str, user_ids: list[int], generated_by: str, extra: dict) -> dict:
    run_id = batch.latest_succeeded_run_id(pools)
    run = batch.get_run(pools, run_id) if run_id is not None else None
    agg = aggregate(pools, user_ids, run_id)
    need = _min_team(pools)
    content = {"meta": _meta(pools, settings, rtype, run, generated_by), **extra, "minTeamSize": need, "aggregate": agg, "evolution": EVOLUTION_NONE}
    if run_id is None:
        content["note"] = "尚未執行過分析批次，沒有內容。"
    elif agg["withData"] < need:
        agg_min = {"members": agg["members"], "withData": agg["withData"], "suppressed": True}
        content["aggregate"] = agg_min
        content["note"] = f"有資料的人數 {agg['withData']} 少於 {need} 人，為避免辨識個人，不顯示任何彙總值。"
    return content


def team_content(pools: Pools, settings, team_id: int, at: date | None, generated_by: str) -> dict | None:
    with pools.write.connection() as conn:
        team = dict_exec(conn, "SELECT id, name, is_active FROM coach_team WHERE id = %s", (team_id,)).fetchone()
        if team is None:
            return None
        d = at or date.today()
        ids = [r[0] for r in conn.execute("SELECT DISTINCT user_id FROM coach_team_member WHERE team_id = %s AND valid_from <= %s AND (valid_to IS NULL OR valid_to > %s)", (team_id, d, d)).fetchall()]
    return group_content(pools, settings, "team", ids, generated_by, {"team": {"id": team["id"], "name": team["name"], "asOf": d.isoformat()}})


def organization_content(pools: Pools, settings, generated_by: str) -> dict:
    run_id = batch.latest_succeeded_run_id(pools)
    with pools.write.connection() as conn:
        ids = [r[0] for r in conn.execute("SELECT DISTINCT user_id FROM coach_task WHERE run_id = %s", (run_id,)).fetchall()] if run_id else []
        teams = dict_exec(conn, "SELECT t.id, t.name, (SELECT count(DISTINCT m.user_id) FROM coach_team_member m WHERE m.team_id = t.id AND m.valid_from <= current_date AND (m.valid_to IS NULL OR m.valid_to > current_date))::int AS n "
                                "FROM coach_team t WHERE t.is_active ORDER BY lower(t.name)").fetchall()
    need = _min_team(pools)
    c = group_content(pools, settings, "organization", ids, generated_by, {})
    c["teams"] = [{"name": t["name"], "members": t["n"], "reportable": t["n"] >= need} for t in teams]
    return c


# ------------------------------------------------------------------ 轉換（匯出）

def _pct(v):
    return "—" if v is None else f"{round(v * 100)}%"


def _fmt(v, nd=1):
    return "資料不足" if v is None else (f"{v:.{nd}f}" if isinstance(v, float) else str(v))


def to_markdown(rep: dict) -> str:
    c, m = rep["content"], rep["content"]["meta"]
    L = [f"# Agent Coaching {'個人' if m['type'] == 'individual' else 'Team' if m['type'] == 'team' else 'Organization'} 報告"]
    if m["simulated"]:
        L += ["", "> **模擬資料**：本報告使用示範／模擬資料，不代表真實使用者。"]
    L += ["", f"- 產製時間：{m['generatedAt']}（{m['generatedBy']}）"]
    if m.get("period"):
        L.append(f"- 資料期間：{m['period']['from']} ～ {m['period']['to']}")
    L.append(f"- 批次：#{m['run']['id'] if m.get('run') else '—'}；規則版本：v{m.get('ruleVersion') or '—'}；公式版本：{json.dumps(m['formulaVersions'], ensure_ascii=False)}")
    if m["type"] == "individual":
        L.append(f"- 對象代號：{c['subjectCode']}")
    if m["type"] == "team":
        L.append(f"- 團隊：{c['team']['name']}（截至 {c['team']['asOf']}）")
    L += ["", f"> {m['disclaimer']}", f"> 校準狀態：{m['calibration']}（暫行口徑，尚未校準）", ""]
    if c.get("note"):
        L += [f"**{c['note']}**", ""]
    if m["type"] == "individual" and c.get("hasData"):
        L += ["## 分數", "", "| 維度 | 分數 | 有效覆蓋率 | 任務數 | 說明 |", "|---|---:|---:|---:|---|"]
        for s in c["scores"]:
            L.append(f"| {s['label']} | {_fmt(s['score'])} | {_pct(s['coverage'])} | {s['tasks']} | {s['reason'] or ''} |")
        mat = (c["profile"] or {}).get("maturity") or {}
        L += ["", "## 協作成熟度", "", mat.get("statement") or f"不評等：{mat.get('reason', '資料不足')}", ""]
        L += ["## 行為輪廓", ""]
        for t in (c["profile"] or {}).get("tendencies", []):
            L.append(f"- {t['label']}：{t['level'] or '資料不足'}" + (f"（{t['reason']}）" if t["reason"] and not t["level"] else ""))
        L += ["", "## 改善建議", ""]
        for r in c["recommendations"] or [{"label": "（無）", "priority": "", "observation": "目前沒有可提出的建議。", "judgement": "", "action": "", "confidence": 0}]:
            L += [f"### {r['label']}（{r['priority']}，信心 {round(r['confidence'] * 100)}%）", "", f"- **觀察事實**：{r['observation']}", f"- **分析判斷**：{r['judgement']}", f"- **建議行動**：", ""]
            L += [f"  {ln}" for ln in r["action"].splitlines()] + [""]
        if c["notEvaluated"]:
            L += ["### 尚未評估", ""] + [f"- {n['label']}：{n['reason']}" for n in c["notEvaluated"]] + [""]
        L += ["## Skill 建議", ""] + ([f"{r['rank']}. {r['name']}（{r['priority']}）：{r['reason']}" for r in c["skills"]["roadmap"]] or ["目前沒有 Skill 建議。"]) + [""]
        L += ["## 效率指標", ""] + [f"- {x['metric']}（{x['source']}）：{_fmt(x['value'], 2)}" + (f"（{x['reason']}）" if x["value"] is None and x["reason"] else "") for x in c["metrics"] if x["source"] == "all"] + [""]
        L += ["## 證據", "", f"共 {c['evidence']['total']} 筆。"]
    elif m["type"] in ("team", "organization"):
        a = c["aggregate"]
        L += [f"成員 {a['members']} 人，有資料 {a['withData']} 人。", ""]
        if a.get("suppressed"):
            L.append("（人數不足，未顯示彙總值）")
        elif a.get("dimensions"):
            L += ["## 維度彙總", "", "| 維度 | 有分數 | 資料不足 | 平均 | 中位數 | 平均覆蓋率 |", "|---|---:|---:|---:|---:|---:|"]
            for d in a["dimensions"].values():
                L.append(f"| {d['label']} | {d['scored']} | {d['insufficient']} | {_fmt(d['mean'])} | {_fmt(d['median'])} | {_pct(d['meanCoverage'])} |")
            L += ["", "## 成熟度分布", ""] + [f"- {k}：{v}" for k, v in a["maturity"].items()] + [""]
    L += ["", "---", "報告內容為產製當下的快照；之後的批次或規則變更不會改變本報告。"]
    return "\n".join(L) + "\n"


def to_html(rep: dict) -> str:
    md = to_markdown(rep)
    body = []
    in_table = False
    for ln in md.splitlines():
        e = html.escape(ln)
        if ln.startswith("|"):
            cells = [html.escape(x.strip()) for x in ln.strip("|").split("|")]
            if set("".join(cells)) <= set("-: "):
                continue
            tag = "th" if not in_table else "td"
            if not in_table:
                body.append("<table>")
            in_table = True
            body.append("<tr>" + "".join(f"<{tag}>{x}</{tag}>" for x in cells) + "</tr>")
            continue
        if in_table:
            body.append("</table>")
            in_table = False
        if ln.startswith("### "):
            body.append(f"<h3>{html.escape(ln[4:])}</h3>")
        elif ln.startswith("## "):
            body.append(f"<h2>{html.escape(ln[3:])}</h2>")
        elif ln.startswith("# "):
            body.append(f"<h1>{html.escape(ln[2:])}</h1>")
        elif ln.startswith("> "):
            body.append(f"<blockquote>{html.escape(ln[2:])}</blockquote>")
        elif ln.startswith("- "):
            body.append(f"<p class='li'>• {html.escape(ln[2:])}</p>")
        elif ln.strip() == "---":
            body.append("<hr>")
        elif ln.strip():
            body.append(f"<p>{e}</p>")
    if in_table:
        body.append("</table>")
    css = ("body{font-family:'Noto Sans TC','Microsoft JhengHei',sans-serif;max-width:190mm;margin:16px auto;padding:0 12px;line-height:1.55;color:#222}"
           "table{border-collapse:collapse;width:100%;margin:8px 0}td,th{border:1px solid #bbb;padding:4px 8px;font-size:13px}th{background:#f1f1f1}"
           "blockquote{border-left:4px solid #bbb;margin:8px 0;padding:2px 12px;color:#444;background:#fafafa}.li{margin:2px 0 2px 12px}"
           "@page{size:A4;margin:14mm}@media print{body{margin:0;max-width:none}}")
    return f"<!doctype html><html lang='zh-Hant'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Agent Coaching 報告</title><style>{css}</style></head><body>{''.join(body)}</body></html>"
