"""Skill Intelligence：推薦（FR-601）、Roadmap（FR-602）、草稿產生（FR-603）。

- 推薦**必須有證據**（來自改善建議或可靠評估的行為比率／任務分類／欄位事實）；沒有證據不推薦；已在使用的 Skill 不重複推薦。
- 草稿預設由範本產生（確定性）；LLM 可用時（purpose=skill_draft，輸入只有範本與結構化摘要，不含對話）可改寫，輸出必須通過安全掃描，否則退回範本。
- **第一版只產生草稿**：此模組不寫任何檔案、不呼叫任何 Agent 的安裝機制。
"""
from __future__ import annotations

import hashlib
import json
from collections import Counter, defaultdict
from dataclasses import dataclass, field

from .analysis import TaskFeature
from .llm import Gateway
from .llm import prompts
from .profile import RELIABLE_CATEGORY_CONFIDENCE
from .recommend import AREA_LABEL, AREAS, UserRecs
from .scoring import ScoringResult, merged_params
from .skillscan import scan

SKILL_FORMULA_VERSION = "k1"
PRIORITY_ORDER = {"high": 0, "medium": 1, "low": 2}


@dataclass(frozen=True)
class SkillDef:
    key: str
    name: str
    description: str          # 檔頭 description（英文，供 Agent 判斷何時使用）
    summary: str              # 給使用者看的一句話
    objective: str
    workflow: tuple[str, ...]
    output: tuple[str, ...]
    guardrails: tuple[str, ...]
    #: 判斷『使用者已經有類似 Skill』的名稱關鍵字（小寫）
    name_tokens: tuple[str, ...]


CATALOG: tuple[SkillDef, ...] = (
    SkillDef(
        "task-planning", "Task Planning", "Analyze a complex task and produce a structured execution plan (goal, subtasks, order, deliverables, acceptance criteria) before any work starts.",
        "動手前先產出任務計畫：目標、子任務、順序、產出與驗收標準。", "Help the user plan multi-step work before execution so that scope and acceptance criteria are agreed first.",
        ("Restate the goal and constraints in one paragraph and ask about anything ambiguous.", "Break the work into subtasks that can each be finished and verified in one or two turns.",
         "Define the execution order and the dependencies between subtasks.", "List the expected deliverables and the acceptance criteria for each subtask.", "Present the plan and wait for the user's approval before doing any work."),
        ("Goal and constraints", "Subtask list with order and dependencies", "Deliverables and acceptance criteria", "Risks and open questions"),
        ("Do not create or modify files until the user approves the plan.", "Keep each subtask small enough to verify independently."), ("plan", "planning")),
    SkillDef(
        "qa-reviewer", "QA Reviewer", "Review a finished change for correctness and run or propose the relevant tests and checks before reporting completion.",
        "回報完成前先自我檢查：執行或列出相關測試，並如實回報結果。", "Make verification a habit: check the change against its acceptance criteria and report real results.",
        ("List the acceptance criteria that the change must satisfy.", "Identify the tests, builds or linters that cover the change and run them if the environment allows.",
         "Report the exact commands that were run and their complete output; never claim a test passed without evidence.", "Point out untested areas and propose additional checks."),
        ("Acceptance criteria checklist", "Commands run and their results", "Untested areas and recommended follow-ups"),
        ("Never state that tests passed unless the output shows it.", "Do not change production code during review unless the user asks."), ("qa", "review", "test", "qc")),
    SkillDef(
        "requirement-analysis", "Requirement Analysis", "Turn a vague request into a confirmed requirement: scope, acceptance criteria, constraints and open questions.",
        "把模糊需求收斂成確認過的需求：範圍、驗收標準、限制與待釐清事項。", "Reduce rework caused by changing requirements by agreeing on the requirement before implementation.",
        ("Summarize the request and list what is in and out of scope.", "Ask the minimum number of clarifying questions needed to remove ambiguity.", "Write acceptance criteria that can be checked.", "Confirm the final requirement with the user and record unresolved questions."),
        ("Scope (in and out)", "Acceptance criteria", "Constraints and assumptions", "Open questions"),
        ("Do not start implementation before the requirement is confirmed.",), ("requirement", "req-", "spec", "analyst")),
    SkillDef(
        "debugging-assistant", "Debugging Assistant", "Follow a standard debugging procedure: reproduce, isolate, form hypotheses, verify, fix and prevent regression.",
        "標準化除錯流程：重現、縮小範圍、提出假設、驗證、修復、避免復發。", "Make debugging systematic so that fixes are based on evidence rather than guesses.",
        ("Reproduce the problem and record the exact steps and error output.", "Isolate the smallest failing case.", "List hypotheses and design a quick check for each.", "Fix the root cause, not only the symptom.", "Add or run a test that would have caught the bug."),
        ("Reproduction steps", "Root cause", "Fix and verification", "Regression test"),
        ("Do not apply speculative fixes without a hypothesis being checked.",), ("debug",)),
    SkillDef(
        "technical-evaluation", "Technical Evaluation", "Compare technical options with explicit criteria and produce a decision matrix and recommendation.",
        "先定義評估標準，再比較方案並產出決策矩陣與建議。", "Shorten option comparison by agreeing on criteria first and making trade-offs explicit.",
        ("Clarify the decision to be made and the constraints.", "Agree on evaluation criteria and their weights with the user.", "Score each option against the criteria with a short justification.", "Summarize trade-offs and recommend one option with the conditions under which it would change."),
        ("Criteria and weights", "Decision matrix", "Recommendation and trade-offs"),
        ("State assumptions explicitly; do not hide uncertainty.",), ("evaluat", "compare", "decision", "tech")),
    SkillDef(
        "documentation", "Documentation", "Produce and check technical documentation: structure, accuracy against the code, and completeness.",
        "撰寫並檢查技術文件：結構、與程式碼是否一致、是否完整。", "Keep documentation accurate and consistent with the implementation.",
        ("Identify the audience and the purpose of the document.", "Outline the structure before writing.", "Verify every technical statement against the code or configuration it describes.", "Check for missing sections, outdated names and broken references."),
        ("Document outline", "Draft or revision", "Consistency check notes"),
        ("Do not describe behavior that has not been verified in the code.",), ("doc", "readme", "write-up")),
    SkillDef(
        "agent-orchestration", "Agent Orchestration", "Divide work between planner, executor and reviewer roles or different agents, and keep the hand-offs explicit.",
        "把工作分給規劃、執行、審查等角色或不同 Agent，並讓交接明確。", "Replace repeated delegation of the same task with a clear division of labor.",
        ("Decide which role or agent owns each part of the task.", "Write a short hand-off note for each transition: inputs, expected output and acceptance criteria.", "Collect the results, compare them against the acceptance criteria and decide the next step."),
        ("Role assignment", "Hand-off notes", "Consolidated result and decision"),
        ("Do not give the same task to multiple agents without stating why.",), ("orchestr", "multi-agent", "delegat")),
)
CATALOG_BY_KEY = {s.key: s for s in CATALOG}


@dataclass
class SkillRec:
    user_id: int
    skill_key: str
    priority: str
    reason: str
    area: str | None
    evidence: list[dict]
    confidence: float
    basis: str
    rank: int = 0


# ------------------------------------------------------------------ 推薦

def _already_using(skill: SkillDef, skills_stats: dict, uid: int) -> str | None:
    for (u, _src, name), (called, _attr, _men) in sorted(skills_stats.items()):
        if u == uid and called > 0 and any(tok in name.lower() for tok in skill.name_tokens):
            return name
    return None


def recommend(
    tasks: list[TaskFeature], sc: ScoringResult, profiles: dict[int, dict], recs: dict[int, UserRecs], skills_stats: dict,
    categories: dict[str, tuple[str, float]], rule_params: dict | None,
) -> dict[int, dict]:
    """回傳 {user_id: {"recs": [SkillRec…], "skipped": [{"skillKey","reason"}]}}。"""
    p = merged_params(rule_params)
    by_user: dict[int, list[TaskFeature]] = defaultdict(list)
    for t in tasks:
        by_user[t.user_id].append(t)
    scores: dict[int, dict] = defaultdict(dict)
    for s in sc.scores:
        scores[s.user_id][s.dimension] = s
    out = {}
    for uid, ts in sorted(by_user.items()):
        found: dict[str, SkillRec] = {}
        skipped: list[dict] = []
        ur = recs.get(uid) or UserRecs()
        rec_by_area = {r.area: r for r in ur.recs}

        def add(key, priority, reason, area, evidence, confidence, basis):
            if key in found and PRIORITY_ORDER[found[key].priority] <= PRIORITY_ORDER[priority]:
                found[key].evidence.extend(e for e in evidence if e not in found[key].evidence)
                return
            found[key] = SkillRec(uid, key, priority, reason, area, list(evidence), confidence, basis)

        if len(ts) >= p["min_tasks"]:
            # 1) 由改善建議推得
            for area, key in (("task_planning", "task-planning"), ("decomposition", "task-planning"), ("verification", "qa-reviewer"), ("agent_selection", "agent-orchestration")):
                r = rec_by_area.get(area)
                if r:
                    add(key, r.priority, f"改善建議「{AREA_LABEL[area]}」：{r.observation}", area, r.evidence, r.confidence, r.basis)
            # 2) 由可靠評估的行為比率推得
            def comp(dim, beh):
                s = scores[uid].get(dim)
                return next((c for c in (s.components if s else []) if c["behavior"] == beh and c.get("usedInScore")), None)
            c = comp("thinking", "requirement_refinement")
            if c and c["rate"] is not None and c["rate"] >= 0.5:
                add("requirement-analysis", "medium", f"在 {round(c['weight'])} 個多輪任務中，{c['presentTasks']} 個（{round(c['rate'] * 100)}%）觀察到修正或補充先前需求的跡象。", None,
                    [{"type": "rate", "behavior": "requirement_refinement", "rate": c["rate"], "eligibleTasks": round(c["weight"]), "presentTasks": c["presentTasks"], "explorer": {"behavior": "requirement_refinement"}}],
                    round(min(0.8, 0.5 + 0.3 * min(1, c["weight"] / 20)), 2), "llm")
            c = comp("thinking", "decision_making")
            if c and c["rate"] is not None and c["rate"] >= 0.4:
                add("technical-evaluation", "low", f"在 {round(c['weight'])} 個實質任務中，{c['presentTasks']} 個（{round(c['rate'] * 100)}%）觀察到比較方案或做取捨的跡象。", None,
                    [{"type": "rate", "behavior": "decision_making", "rate": c["rate"], "eligibleTasks": round(c["weight"]), "presentTasks": c["presentTasks"], "explorer": {"behavior": "decision_making"}}],
                    round(min(0.8, 0.5 + 0.3 * min(1, c["weight"] / 20)), 2), "llm")
            # 3) 由任務分類推得（只採用可信的分類）
            reliable = [categories[t.session_id] for t in ts if t.session_id in categories and categories[t.session_id][1] >= RELIABLE_CATEGORY_CONFIDENCE]
            if len(reliable) >= max(p["min_tasks"], len(ts) * 0.5):
                cnt = Counter(c for c, _ in reliable)
                for cat, key in (("Debugging", "debugging-assistant"), ("Documentation", "documentation")):
                    share = cnt[cat] / len(reliable)
                    if share >= 0.25:
                        add(key, "medium" if share >= 0.4 else "low", f"在 {len(reliable)} 個分類可信的任務中，{cnt[cat]} 個（{round(share * 100)}%）屬於「{cat}」。", None,
                            [{"type": "category_share", "category": cat, "share": round(share, 4), "tasks": cnt[cat], "of": len(reliable)}],
                            round(min(0.8, 0.5 + 0.3 * min(1, len(reliable) / 20)), 2), "llm")
            # 4) 由跨 Agent 流向推得（事實）
            st = (profiles.get(uid) or {}).get("strategy") or {}
            trans = sum((st.get("crossAgentTransitions") or {}).values())
            if trans >= 10:
                add("agent-orchestration", "low", f"觀察到 {trans} 次在 24 小時內於不同 Agent 之間接續工作。", "agent_selection",
                    [{"type": "transitions", "total": trans, "detail": st.get("crossAgentTransitions")}], round(min(0.9, 0.5 + 0.3 * min(1, trans / 20)), 2), "fact")
        # 排除已在使用的
        final = []
        for key, r in found.items():
            used = _already_using(CATALOG_BY_KEY[key], skills_stats, uid)
            if used:
                skipped.append({"skillKey": key, "reason": f"你已經在使用類似的 Skill「{used}」"})
                continue
            final.append(r)
        final.sort(key=lambda r: (PRIORITY_ORDER[r.priority], -r.confidence, [s.key for s in CATALOG].index(r.skill_key)))
        for i, r in enumerate(final, start=1):
            r.rank = i
        out[uid] = {"recs": final, "skipped": sorted(skipped, key=lambda s: s["skillKey"])}
    return out


# ------------------------------------------------------------------ 草稿

def render_template(skill: SkillDef, observations: list[str]) -> str:
    """確定性範本。個人化段落只放『觀察事實』（數字與 Skill 名稱），不放對話內容。"""
    lines = [
        "---", f"name: {skill.key}", "description: >", f"  {skill.description}", "---",
        "<!-- Agent Coaching 產生的草稿（範本）。使用前請完整審閱與修改；系統不會自動安裝或部署。 -->", "",
        f"# {skill.name} Skill", "", "## Objective", "", skill.objective, "", "## Workflow", "",
    ]
    lines += [f"{i}. {w}" for i, w in enumerate(skill.workflow, start=1)]
    lines += ["", "## Output", ""] + [f"- {o}" for o in skill.output]
    lines += ["", "## Guardrails", ""] + [f"- {g}" for g in skill.guardrails]
    if observations:
        lines += ["", "## Why this skill was suggested", ""] + [f"- {o}" for o in observations[:3]]
    return "\n".join(lines) + "\n"


def content_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def validate_draft(skill_key: str):
    def _v(obj: dict) -> dict:
        content = str(obj["content"])
        res = scan(content, skill_key)
        if not res["passed"]:
            raise ValueError("草稿未通過安全掃描：" + "；".join(f["message"] for f in res["findings"] if f["severity"] == "block")[:200])
        return {"content": content}
    return _v


def generate(skill_key: str, observations: list[str], gw: Gateway | None) -> tuple[str, str, int | None, str | None]:
    """回傳 (內容, generated_by, llm_call_id, prompt_version)。LLM 不可用、失敗或輸出未過掃描 → 範本。"""
    skill = CATALOG_BY_KEY[skill_key]
    template = render_template(skill, observations)
    if gw is not None and gw.available("skill_draft"):
        user = json.dumps({"skillKey": skill_key, "skillName": skill.name, "template": template, "observations": observations[:3]}, ensure_ascii=False)
        res = gw.call_json("skill_draft", prompts.PROMPT_VERSIONS["skill_draft"], prompts.SYSTEM_SKILL_DRAFT, user, validate_draft(skill_key))
        if res is not None:
            out, call_id = res
            return out["content"], "llm", call_id, prompts.PROMPT_VERSIONS["skill_draft"]
    return template, "template", None, None


def catalog_json() -> list[dict]:
    return [{"key": s.key, "name": s.name, "summary": s.summary} for s in CATALOG]


__all__ = ["CATALOG", "CATALOG_BY_KEY", "SkillRec", "recommend", "generate", "render_template", "content_hash", "AREAS"]
