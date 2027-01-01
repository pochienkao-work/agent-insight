"""行為證據產生（FR-101～104、106）：規則先行，依 detection_mode 決定是否由 LLM 確認或判讀。

流程（每個 session）
  A 層 rule           規則證據直接入庫（欄位即事實）。
  B 層 rule_then_llm  規則篩出候選 → LLM 確認；LLM 不可用／失敗則保留規則候選（信心上限 0.4，計入 coverage 缺口）。
  C 層 llm            LLM 對使用者訊息片段判讀；不可用／失敗則用粗略規則後備。
  任務分類            規則粗分 → LLM 精修；不可用則保留規則結果（低信心）。
每一筆證據都必須有來源參照（message_id 或 tool_use_id），沒有參照的 LLM 輸出一律丟棄（validate_* 已過濾）。
"""
from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime

from ..db import Pools, dict_exec
from . import confidence as conf
from . import feasibility
from .analysis import TaskFeature
from .llm import Gateway
from .llm import prompts
from .rules import Candidate, Msg, SessionData, Tool, run_rules

TEXT_CHARS = 2000

_MESSAGES_SQL = """
SELECT m.id, m.session_id, m.external_id, m.role, m.ts, m.model, m.skill, m.command, m.sidechain,
       left(coalesce(string_agg(p.content, E'\\n' ORDER BY p.seq), ''), %(n)s) AS text
FROM public.message m
JOIN public.session s ON s.session_id = m.session_id
LEFT JOIN public.message_part p ON p.message_id = m.id
WHERE s.first_ts >= %(f)s AND s.first_ts < %(t)s
GROUP BY m.id, m.session_id, m.external_id, m.role, m.ts, m.model, m.skill, m.command, m.sidechain
ORDER BY m.session_id, m.ts, m.id
"""

_TOOLS_SQL = """
SELECT t.tool_use_id, t.message_id, m.session_id, t.name, t.file_path, t.skill_name
FROM public.tool_call t
JOIN public.message m ON m.id = t.message_id
JOIN public.session s ON s.session_id = m.session_id
WHERE s.first_ts >= %(f)s AND s.first_ts < %(t)s
ORDER BY m.session_id, m.ts, m.id, t.tool_use_id
"""


@dataclass
class EvidenceRow:
    user_id: int
    source: str
    session_id: str
    turn_id: str | None
    message_id: int | None
    tool_use_id: str | None
    evidence_type: str
    behavior: str
    observation: str
    confidence: float
    detector: str
    rule_key: str | None
    llm_call_id: int | None
    ts: datetime | None


@dataclass
class EvidenceResult:
    rows: list[EvidenceRow] = field(default_factory=list)
    #: session_id → (category, confidence)
    categories: dict[str, tuple[str, float]] = field(default_factory=dict)
    #: (user_id, source, behavior) → {"evaluated": n, "modes": Counter}
    evaluated: dict[tuple[int, str, str], dict] = field(default_factory=dict)
    #: (session_id, behavior) → (user_id, source, basis)；basis：fact｜llm｜fallback（見 migration 005）
    evals: dict[tuple[str, str], tuple[int, str, str]] = field(default_factory=dict)
    #: session_id → 第一則使用者訊息的前 200 字（重複委派偵測用；只在記憶體中使用，不入庫）
    first_text: dict[str, str] = field(default_factory=dict)
    #: 規則與 LLM 的一致程度：B 層＝候選被確認的比例；C 層＝LLM 判讀與後備規則的重疊（偵測層級校準用）
    agreement: dict = field(default_factory=lambda: {"B": {}, "C": {}})
    stats: dict = field(default_factory=dict)


def load_sessions(pools: Pools, tasks: list[TaskFeature], period_from: datetime, period_to: datetime) -> dict[str, SessionData]:
    wanted = {t.session_id: t for t in tasks}
    sessions = {sid: SessionData(sid, t.source, t.user_id) for sid, t in wanted.items()}
    params = {"f": period_from, "t": period_to, "n": TEXT_CHARS}
    with pools.read.connection() as conn:
        for r in dict_exec(conn, _MESSAGES_SQL, params):
            sd = sessions.get(r["session_id"])
            if sd is not None:
                sd.messages.append(Msg(r["id"], r["external_id"], r["role"], r["ts"], r["model"], r["skill"], r["command"], r["sidechain"], r["text"] or ""))
        for r in dict_exec(conn, _TOOLS_SQL, params):
            sd = sessions.get(r["session_id"])
            if sd is not None:
                sd.tools.append(Tool(r["tool_use_id"], r["message_id"], r["name"], r["file_path"], r["skill_name"]))
    return sessions


# ------------------------------------------------------------------ 任務分類（FR-106）

_CATEGORY_KEYWORDS = {
    "Debugging": r"(除錯|debug|bug|錯誤|error|exception|失敗|修復|crash|堆疊)",
    "Testing": r"(測試|\btest|pytest|vitest|jest|覆蓋率|coverage|驗收)",
    "Documentation": r"(文件|文檔|readme|document|說明書|簡報|報告|spec|規格書)",
    "Architecture Design": r"(架構|設計|architecture|design|模組劃分|資料模型|schema|介面設計)",
    "Research": r"(研究|調查|搜尋|research|比較|survey|有哪些|介紹)",
    "Data Analysis": r"(資料分析|統計|分析資料|sql|query|報表|圖表|dataframe|csv)",
    "Project Planning": r"(計畫|規劃|時程|roadmap|里程碑|專案管理|排程)",
    "Coding": r"(實作|新增功能|寫一個|implement|重構|refactor|function|元件|api)",
}
_EDIT_TOOLS = {"edit", "write", "multiedit", "notebookedit", "apply_patch", "write_to_file", "replace_file_content", "multi_replace_file_content", "write_file", "edit_file"}


def coarse_category(sd: SessionData) -> tuple[str, float]:
    """規則粗分（低信心，上限 0.4）：關鍵字計分＋有無檔案變更類工具。"""
    text = "\n".join(m.text for m in sd.user_turns()[:6])
    score: Counter = Counter()
    for cat, pat in _CATEGORY_KEYWORDS.items():
        score[cat] += len(re.findall(pat, text, re.IGNORECASE))
    edits = sum(1 for t in sd.tools if t.name.lower() in _EDIT_TOOLS)
    if edits >= 3:
        score["Coding"] += 2
    if not score or max(score.values()) == 0:
        return ("Coding", 0.25) if edits else ("Problem Solving", 0.2)
    best = max(score.items(), key=lambda kv: (kv[1], kv[0]))
    total = sum(score.values())
    return best[0], round(min(0.4, 0.2 + 0.2 * best[1] / total), 3)


def classify_task(sd: SessionData, gw: Gateway) -> tuple[tuple[str, float], str]:
    """回傳 ((類別, 信心), 方式 rule｜llm)。"""
    rule_cat = coarse_category(sd)
    if not gw.available("task_category"):
        return rule_cat, "rule"
    snippets = [m.text[:300] for m in sd.user_turns()[:3]]
    tools = Counter(t.name for t in sd.tools).most_common(8)
    user = json.dumps({"user_snippets": snippets, "tools": tools}, ensure_ascii=False)
    res = gw.call_json("task_category", prompts.PROMPT_VERSIONS["task_category"], prompts.SYSTEM_TASK_CATEGORY, user, prompts.validate_task_category)
    if res is None:
        return rule_cat, "rule"
    out, _ = res
    return (out["category"], round(min(0.85, out["confidence"] * 0.9), 3)), "llm"


# ------------------------------------------------------------------ 證據

def _row(sd: SessionData, c: Candidate, *, detector: str, confidence: float, llm_call_id: int | None = None, observation: str | None = None) -> EvidenceRow:
    return EvidenceRow(
        sd.user_id, sd.source, sd.session_id, c.turn_id, c.message_id, c.tool_use_id, c.evidence_type, c.behavior,
        (observation or c.observation)[:300], confidence, detector, c.rule_key if detector != "llm" else None, llm_call_id, c.ts,
    )


def _confirm_with_llm(sd: SessionData, behavior: str, spec: dict, cands: list[Candidate], gw: Gateway, max_cands: int) -> tuple[list[EvidenceRow], bool]:
    """B 層：把需要確認的文字候選送 LLM。回傳 (確認後的證據, LLM 是否成功處理)。"""
    to_confirm = [c for c in cands if c.llm_confirm and c.message_id is not None][:max_cands]
    if not to_confirm:
        return [], True
    ids = {c.message_id for c in to_confirm}
    user = json.dumps(
        {"behavior": behavior, "definition": spec.get("definition", ""),
         "candidates": [{"id": c.message_id, "role": "user" if c.evidence_type == "user_text" else "assistant", "text": c.snippet} for c in to_confirm]},
        ensure_ascii=False,
    )
    res = gw.call_json("behavior_confirm", prompts.PROMPT_VERSIONS["behavior_confirm"], prompts.SYSTEM_BEHAVIOR_CONFIRM, user, prompts.validate_behavior_confirm(ids))
    if res is None:
        return [], False
    out, call_id = res
    by_id = {r["id"]: r for r in out["results"]}
    rows = []
    for c in to_confirm:
        r = by_id.get(c.message_id)
        if r and r["confirmed"]:
            rows.append(_row(sd, c, detector="rule+llm", llm_call_id=call_id, observation=r["observation"],
                             confidence=conf.combine(detector="rule+llm", evidence_type=c.evidence_type, rule_conf=c.rule_conf, llm_conf=r["confidence"], behavior=behavior)))
    return rows, True


def _judge_with_llm(sd: SessionData, behaviors: dict[str, dict], gw: Gateway, max_snippets: int, snippet_chars: int) -> tuple[list[EvidenceRow], bool]:
    """C 層：對使用者訊息片段一次判讀多個行為。"""
    users = sd.user_turns()[:max_snippets]
    if not users or not behaviors:
        return [], True
    ids = {m.id for m in users}
    by_id = {m.id: m for m in users}
    user = json.dumps(
        {"behaviors": [{"behavior": b, "definition": s.get("definition", "")} for b, s in behaviors.items()],
         "messages": [{"id": m.id, "text": m.text[:snippet_chars]} for m in users]},
        ensure_ascii=False,
    )
    res = gw.call_json("behavior_judge", prompts.PROMPT_VERSIONS["behavior_judge"], prompts.SYSTEM_BEHAVIOR_JUDGE, user,
                       prompts.validate_behavior_judge(set(behaviors), ids))
    if res is None:
        return [], False
    out, call_id = res
    rows = []
    for r in out["results"]:
        m = by_id[r["message_id"]]
        rows.append(EvidenceRow(
            sd.user_id, sd.source, sd.session_id, m.external_id, m.id, None, "user_text", r["behavior"], r["observation"][:300],
            conf.combine(detector="llm", evidence_type="user_text", rule_conf=None, llm_conf=r["confidence"], behavior=r["behavior"]),
            "llm", None, call_id, m.ts,
        ))
    return rows, True


def generate(pools: Pools, tasks: list[TaskFeature], period_from: datetime, period_to: datetime, rule_set: dict, gw: Gateway) -> EvidenceResult:
    rules = (rule_set.get("rules") or {}).get("behaviors") or {}
    params = rule_set.get("params") or {}
    max_cands = int(params.get("max_candidates_per_behavior", 5))
    max_snips = int(params.get("max_user_snippets", 6))
    snip_chars = int(params.get("snippet_chars", 400))
    res = EvidenceResult()
    if not rules:
        res.stats = {"evidence": 0, "note": "規則集沒有行為規則"}
        return res
    sessions = load_sessions(pools, tasks, period_from, period_to)
    flags = {t.session_id: t.flags for t in tasks}
    mode_counts: Counter = Counter()
    llm_failed_sessions = 0

    for t in tasks:
        sd = sessions[t.session_id]
        fl = flags[t.session_id]
        # 任務分類（FR-106）
        users_ = sd.user_turns()
        if users_:
            res.first_text[sd.session_id] = users_[0].text[:200]
        (cat, cconf), how = classify_task(sd, gw)
        res.categories[sd.session_id] = (cat, cconf)
        mode_counts["task_category:" + how] += 1

        c_behaviors: dict[str, dict] = {}
        c_fallback_rules: dict[str, list[Candidate]] = {}
        for beh in feasibility.BEHAVIORS:
            if beh.key == "task_category":
                continue
            spec = rules.get(beh.key)
            if not spec or spec.get("detection_mode", "off") == "off":
                continue
            # 前提：這個 session 具備所需欄位、且來源本來就可能有此類資料，才評估（與 coverage 的『可觀測』一致）
            if beh.source_detectability().get(sd.source) == feasibility.NO or not feasibility.observable(fl, beh.requires):
                continue
            mode = spec["detection_mode"]
            cands = run_rules(sd, beh.key, spec)
            key = (sd.user_id, sd.source, beh.key)
            ev = res.evaluated.setdefault(key, {"evaluated": 0, "modes": Counter()})

            if mode == "rule":
                for c in cands:
                    res.rows.append(_row(sd, c, detector="rule", confidence=conf.combine(detector="rule", evidence_type=c.evidence_type, rule_conf=c.rule_conf, llm_conf=None, behavior=beh.key)))
                ev["evaluated"] += 1
                ev["modes"]["rule"] += 1
                res.evals[(sd.session_id, beh.key)] = (sd.user_id, sd.source, "fact")
            elif mode == "rule_then_llm":
                facts = [c for c in cands if not c.llm_confirm]       # 事實類候選（工具、Skill…）不需確認
                texts = [c for c in cands if c.llm_confirm]
                for c in facts:
                    res.rows.append(_row(sd, c, detector="rule", confidence=conf.combine(detector="rule", evidence_type=c.evidence_type, rule_conf=c.rule_conf, llm_conf=None, behavior=beh.key)))
                if texts and gw.available("behavior_confirm"):
                    rows, ok = _confirm_with_llm(sd, beh.key, spec, texts, gw, max_cands)
                    if ok:
                        agg = res.agreement["B"].setdefault(beh.key, {"candidates": 0, "confirmed": 0})
                        agg["candidates"] += len(texts[:max_cands])
                        agg["confirmed"] += len(rows)
                        res.rows.extend(rows)
                        ev["modes"]["rule_then_llm"] += 1
                        res.evals[(sd.session_id, beh.key)] = (sd.user_id, sd.source, "llm")
                    else:  # LLM 失敗 → 保留規則候選（低信心）
                        llm_failed_sessions += 1
                        for c in texts[:max_cands]:
                            res.rows.append(_row(sd, c, detector="rule", confidence=conf.combine(detector="rule", evidence_type=c.evidence_type, rule_conf=c.rule_conf, llm_conf=None, behavior=beh.key, fallback=True)))
                        ev["modes"]["rule_fallback"] += 1
                        res.evals[(sd.session_id, beh.key)] = (sd.user_id, sd.source, "fallback")
                else:
                    if not texts and gw.available("behavior_confirm"):
                        res.evals[(sd.session_id, beh.key)] = (sd.user_id, sd.source, "llm")  # LLM 可用且沒有候選需要確認：已完整評估
                    else:
                        res.evals[(sd.session_id, beh.key)] = (sd.user_id, sd.source, "fallback")
                    for c in texts[:max_cands]:
                        res.rows.append(_row(sd, c, detector="rule", confidence=conf.combine(detector="rule", evidence_type=c.evidence_type, rule_conf=c.rule_conf, llm_conf=None, behavior=beh.key, fallback=bool(texts))))
                    ev["modes"]["rule_fallback" if texts else "rule_then_llm"] += 1
                ev["evaluated"] += 1
            elif mode == "llm":
                c_behaviors[beh.key] = spec
                c_fallback_rules[beh.key] = cands

        # C 層：一個 session 一次呼叫
        if c_behaviors:
            rows, ok = ([], False)
            if gw.available("behavior_judge"):
                rows, ok = _judge_with_llm(sd, c_behaviors, gw, max_snips, snip_chars)
                if not ok:
                    llm_failed_sessions += 1
            if ok:
                llm_present = {r.behavior for r in rows}
                for b, cands in c_fallback_rules.items():
                    agg = res.agreement["C"].setdefault(b, {"sessions": 0, "llm": 0, "rule": 0, "both": 0})
                    agg["sessions"] += 1
                    agg["llm"] += b in llm_present
                    agg["rule"] += bool(cands)
                    agg["both"] += (b in llm_present) and bool(cands)
                res.rows.extend(rows)
                for b in c_behaviors:
                    ev = res.evaluated.setdefault((sd.user_id, sd.source, b), {"evaluated": 0, "modes": Counter()})
                    ev["evaluated"] += 1
                    ev["modes"]["llm"] += 1
                    res.evals[(sd.session_id, b)] = (sd.user_id, sd.source, "llm")
            else:  # 退回粗略規則：有後備規則的行為算『已評估（後備）』，沒有的不算
                for b, cands in c_fallback_rules.items():
                    ev = res.evaluated.setdefault((sd.user_id, sd.source, b), {"evaluated": 0, "modes": Counter()})
                    if not c_behaviors[b].get("rules"):
                        continue
                    ev["evaluated"] += 1
                    ev["modes"]["rule_fallback"] += 1
                    res.evals[(sd.session_id, b)] = (sd.user_id, sd.source, "fallback")
                    for c in cands:
                        res.rows.append(_row(sd, c, detector="rule", confidence=conf.combine(detector="rule", evidence_type=c.evidence_type, rule_conf=c.rule_conf, llm_conf=None, behavior=b, fallback=True)))

    res.stats = {
        "evidence": len(res.rows),
        "evidenceByDetector": dict(Counter(r.detector for r in res.rows)),
        "categorized": len(res.categories),
        "categoryModes": {k: v for k, v in mode_counts.items()},
        "llmFailedSessions": llm_failed_sessions,
        "agreement": res.agreement,
        "llm": dict(gw.stats),
    }
    return res


def effective_mode(modes: Counter) -> str:
    if not modes:
        return "none"
    return next(iter(modes)) if len(modes) == 1 else "mixed"
