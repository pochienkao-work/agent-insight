"""規則引擎、信心值口徑（純函式，不需資料庫）。每條規則至少一個正例、一個負例（FR-102）；Verification 上限有測試（FR-104）。"""
from __future__ import annotations

import pytest

from app.coach import confidence as conf
from app.coach import feasibility
from app.coach.rules import Msg, SessionData, Tool, default_behaviors, run_rules

BEH = default_behaviors()


def sd(msgs=(), tools=(), source="claude-code"):
    """msgs: (role, text, {model, skill, command, sidechain}) ；tools: (msg_index, name, file_path, skill_name)"""
    s = SessionData("S1", source, 1)
    for i, m in enumerate(msgs, start=1):
        role, text = m[0], m[1]
        kw = m[2] if len(m) > 2 else {}
        s.messages.append(Msg(i, f"ext-{i}", role, f"2026-11-0{min(i, 9)}", kw.get("model"), kw.get("skill"), kw.get("command"), kw.get("sidechain", False), text))
    for j, (mi, name, fp, sk) in enumerate(tools):
        s.tools.append(Tool(f"tu-{j}", mi, name, fp, sk))
    return s


def hits(session, behavior):
    return run_rules(session, behavior, BEH[behavior])


def keys(session, behavior):
    return [c.rule_key for c in hits(session, behavior)]


# ---------------------------------------------------------------- 規則集本身

def test_default_modes_follow_the_feasibility_levels():
    for b in feasibility.BEHAVIORS:
        if b.key == "task_category":
            continue
        expected = {"A": "rule", "B": "rule_then_llm", "C": "llm"}[b.level]
        assert BEH[b.key]["detection_mode"] == expected, b.key
        assert BEH[b.key]["rules"], f"{b.key} 沒有任何規則"


def test_every_rule_has_a_valid_shape():
    allowed = {"text", "multi_turn_text", "tool", "tool_skill", "skill", "sidechain", "model", "repeat_file", "tool_summary"}
    for beh, spec in BEH.items():
        for r in spec["rules"]:
            assert r["kind"] in allowed and 0 < r["confidence"] <= 1, (beh, r["key"])
            assert r["evidence_type"] in {"user_text", "assistant_text", "tool_call", "skill", "message_meta", "session_pattern"}
            if r["kind"] in ("text", "multi_turn_text"):
                assert r["role"] in ("user", "assistant") and r["pattern"]
            if r["kind"] == "tool":
                assert r["names"]
    # 規則 key 全域唯一
    all_keys = [r["key"] for spec in BEH.values() for r in spec["rules"]]
    assert len(all_keys) == len(set(all_keys))


def test_unknown_rule_kind_is_rejected():
    with pytest.raises(ValueError, match="未知的規則種類"):
        run_rules(sd([("user", "x")]), "x", {"rules": [{"key": "k", "kind": "magic", "confidence": 0.5, "observation": "", "evidence_type": "user_text"}]})


# ---------------------------------------------------------------- A 層（事實）

def test_skill_invocation_from_tool_attribution_and_command():
    s = sd(
        [("user", "/plan 做計畫", {"command": "plan"}), ("assistant", "ok", {"skill": "brainstorm"})],
        tools=[(2, "Skill", None, "brainstorm"), (2, "Skill", None, "brainstorm")],
    )
    cs = hits(s, "skill_invocation")
    obs = [c.observation for c in cs]
    assert any("呼叫 Skill「brainstorm」" in o for o in obs)
    assert any("歸屬於 Skill「brainstorm」" in o for o in obs)
    assert any("斜線指令「/plan」" in o for o in obs)
    assert len([o for o in obs if "呼叫 Skill" in o]) == 1  # 同名 Skill 去重
    tool_ev = next(c for c in cs if "呼叫 Skill" in c.observation)
    assert tool_ev.tool_use_id == "tu-0" and tool_ev.message_id == 2 and tool_ev.evidence_type == "skill"
    assert hits(sd([("user", "hi"), ("assistant", "hello")]), "skill_invocation") == []


def test_tool_summary_is_session_level_fact():
    cs = hits(sd([("assistant", "x")], tools=[(1, "Bash", None, None)] * 3 + [(1, "Edit", "/a.py", None)]), "tool_utilization")
    assert len(cs) == 1 and cs[0].evidence_type == "session_pattern" and cs[0].message_id is None
    assert "4 次工具" in cs[0].observation and "Bash×3" in cs[0].observation
    assert hits(sd([("assistant", "x")]), "tool_utilization") == []


def test_delegation_by_sidechain_or_tool():
    assert keys(sd([("assistant", "a", {"sidechain": True}), ("assistant", "b", {"sidechain": True})]), "delegation") == ["deleg.sidechain"]
    s = sd([("assistant", "x")], tools=[(1, "Task", None, None)])
    assert keys(s, "delegation") == ["deleg.tool"]
    assert keys(sd([("assistant", "x", {"sidechain": False})], tools=[(1, "Read", None, None)]), "delegation") == []


def test_human_in_the_loop_tools_case_insensitive_exact():
    assert keys(sd([("assistant", "x")], tools=[(1, "askuserquestion", None, None)]), "human_in_the_loop") == ["hitl.tool"]
    assert keys(sd([("assistant", "x")], tools=[(1, "AskUser", None, None)]), "human_in_the_loop") == []  # 不是精確名稱


def test_model_selection_and_switch():
    s = sd([("assistant", "a", {"model": "m1"}), ("assistant", "b", {"model": "m1"}), ("assistant", "c", {"model": "m2"})])
    obs = [c.observation for c in hits(s, "agent_model_selection")]
    assert obs == ["觀察到使用模型「m1」", "觀察到切換模型「m1」→「m2」"]
    assert hits(sd([("assistant", "a")]), "agent_model_selection") == []


# ---------------------------------------------------------------- B 層（文字候選＋工具事實）

def test_task_planning_text_and_tool():
    assert "plan.user" in keys(sd([("user", "請先規劃一下再動手")]), "task_planning")
    assert "plan.user" in keys(sd([("user", "Please write a plan first")]), "task_planning")
    assert keys(sd([("user", "把按鈕改成藍色")]), "task_planning") == []
    assert "plan.assistant" in keys(sd([("user", "q"), ("assistant", "以下是實作計畫：1. ...")]), "task_planning")
    assert "plan.tool" in keys(sd([("assistant", "x")], tools=[(1, "update_plan", None, None)]), "task_planning")
    cs = hits(sd([("user", "先規劃")]), "task_planning")
    assert cs[0].llm_confirm is True and cs[0].evidence_type == "user_text"


def test_decomposition_text():
    assert "decomp.user" in keys(sd([("user", "幫我拆解成子任務")]), "decomposition")
    assert "decomp.user" in keys(sd([("user", "分成三個階段做")]), "decomposition")
    assert keys(sd([("user", "分成二")]), "decomposition") == []  # 邊界：沒有『步／階段／部分』


def test_verification_requires_text_before_shell_tool_counts():
    shell = [(2, "Bash", None, None)]
    assert keys(sd([("user", "改一下標題"), ("assistant", "好了")], tools=shell), "result_verification") == []  # 只有指令工具不算
    s = sd([("user", "改完請跑測試"), ("assistant", "好了")], tools=shell)
    ks = keys(s, "result_verification")
    assert "verif.user_request" in ks and "verif.exec_tool" in ks
    tool_ev = next(c for c in hits(s, "result_verification") if c.rule_key == "verif.exec_tool")
    assert "無法判定" in tool_ev.observation and tool_ev.rule_conf == 0.3
    assert "verif.assistant_report" in keys(sd([("user", "q"), ("assistant", "pytest: 12 passed")]), "result_verification")


def test_verification_keyword_boundaries():
    assert "verif.user_request" in keys(sd([("user", "請 build 一下")]), "result_verification")
    assert keys(sd([("user", "我們在 rebuild 房子")]), "result_verification") == []  # \bbuild\b：rebuild 不算
    assert "verif.skill" in keys(sd([("assistant", "x")], tools=[(1, "Skill", None, "qc-qa")]), "result_verification")
    assert keys(sd([("assistant", "x")], tools=[(1, "Skill", None, "brainstorm")]), "result_verification") == []


def test_requirement_refinement_only_after_first_turn():
    assert keys(sd([("user", "把這個改成藍色")]), "requirement_refinement") == []  # 第一輪不算
    s = sd([("user", "做登入頁"), ("assistant", "好"), ("user", "不是這樣，而是要用簡訊驗證")])
    assert keys(s, "requirement_refinement") == ["refine.user"]
    assert keys(sd([("user", "做登入頁"), ("assistant", "好"), ("user", "謝謝你")]), "requirement_refinement") == []


def test_review_text_and_skill():
    assert "review.user" in keys(sd([("user", "請 code review 一下")]), "review")
    assert "review.skill" in keys(sd([("assistant", "x")], tools=[(1, "Skill", None, "code-reviewer")]), "review")
    assert keys(sd([("user", "做個頁面")]), "review") == []


def test_rework_repeat_file_threshold_and_text():
    edits = lambda n: [(1, "Edit", "/a.py", None)] * n  # noqa: E731
    assert keys(sd([("assistant", "x")], tools=edits(3)), "rework") == ["rework.repeat_file"]
    assert keys(sd([("assistant", "x")], tools=edits(2)), "rework") == []  # 邊界：2 次不算
    other = [(1, "Edit", "/a.py", None), (1, "Edit", "/b.py", None), (1, "Edit", "/c.py", None)]
    assert keys(sd([("assistant", "x")], tools=other), "rework") == []  # 不同檔案不算
    assert "rework.user" in keys(sd([("user", "還是不行，再試一次")]), "rework")
    c = hits(sd([("assistant", "x")], tools=edits(4)), "rework")[0]
    assert "4 次" in c.observation and c.tool_use_id == "tu-3"


def test_completion_only_looks_at_last_user_turn():
    assert keys(sd([("user", "做 X"), ("assistant", "好"), ("user", "沒問題，謝謝")]), "completion") == ["done.user"]
    assert keys(sd([("user", "謝謝"), ("assistant", "好"), ("user", "再做 Y")]), "completion") == []


# ---------------------------------------------------------------- C 層後備規則

@pytest.mark.parametrize(
    "behavior, positive, negative",
    [
        ("problem_definition", "我的目標是把報表時間縮短", "好"),
        ("context_building", "請看 docs/plan.md 與 @src/app.ts", "幫我寫"),
        ("critical_thinking", "為什麼這樣寫？有沒有風險", "繼續"),
        ("decision_making", "比較兩個方案的優缺點", "繼續"),
    ],
)
def test_c_layer_fallback_rules(behavior, positive, negative):
    assert len(hits(sd([("user", positive)]), behavior)) == 1
    assert hits(sd([("user", negative)]), behavior) == []
    assert BEH[behavior]["detection_mode"] == "llm"
    assert hits(sd([("user", positive)]), behavior)[0].llm_confirm is False  # 後備規則不送 LLM 確認


# ---------------------------------------------------------------- 共通性質

def test_max_per_session_caps_flooding():
    s = sd([("user", f"請先規劃第 {i} 步") for i in range(10)])
    assert len(hits(s, "task_planning")) == 3  # plan.user max_per_session = 3


def test_evidence_always_has_a_reference_or_is_session_pattern():
    s = sd(
        [("user", "請先規劃並跑測試"), ("assistant", "ok", {"model": "m", "skill": "s"})],
        tools=[(2, "Bash", None, None), (2, "Skill", None, "qa"), (2, "update_plan", None, None)],
    )
    for beh in BEH:
        for c in hits(s, beh):
            assert c.message_id is not None or c.tool_use_id is not None or c.evidence_type == "session_pattern", (beh, c.rule_key)
            assert c.observation.startswith("觀察到"), (beh, c.rule_key, c.observation)
            assert "alpha" not in c.observation


def test_observation_never_embeds_message_text():
    secret = "SECRET-TOKEN-12345"
    s = sd([("user", f"請先規劃並跑測試 {secret}"), ("assistant", f"計畫如下 {secret}")])
    for beh in BEH:
        for c in hits(s, beh):
            assert secret not in c.observation  # 觀察描述是模板，不複製對話內容；原文只在 snippet（送 LLM 用，不入庫）


# ---------------------------------------------------------------- 信心值口徑（FR-104）

def test_verification_confidence_never_exceeds_cap():
    assert conf.cap_for("result_verification") == 0.6
    for det, kw in (("rule", dict(rule_conf=0.95, llm_conf=None)), ("rule+llm", dict(rule_conf=0.95, llm_conf=1.0)), ("llm", dict(rule_conf=None, llm_conf=1.0))):
        v = conf.combine(detector=det, evidence_type="user_text", behavior="result_verification", **kw)
        assert v <= 0.6, (det, v)
    assert conf.combine(detector="rule", evidence_type="skill", rule_conf=0.95, llm_conf=None, behavior="result_verification") == 0.6


def test_other_caps():
    assert conf.cap_for("completion") == 0.5 and conf.cap_for("task_planning") == 0.9
    assert conf.combine(detector="rule", evidence_type="tool_call", rule_conf=0.9, llm_conf=None, behavior="task_planning") == 0.9


def test_fact_rules_keep_full_rule_confidence_text_fallback_is_discounted_and_capped():
    assert conf.combine(detector="rule", evidence_type="skill", rule_conf=0.9, llm_conf=None, behavior="skill_invocation", fallback=True) == 0.9  # 事實類不打折
    v = conf.combine(detector="rule", evidence_type="user_text", rule_conf=0.5, llm_conf=None, behavior="task_planning", fallback=True)
    assert v == 0.35  # 0.5 × 0.7
    assert conf.combine(detector="rule", evidence_type="user_text", rule_conf=0.9, llm_conf=None, behavior="task_planning", fallback=True) == 0.4  # 後備上限 0.4


def test_llm_results_never_exceed_the_llm_cap_and_are_blended():
    assert conf.combine(detector="rule+llm", evidence_type="user_text", rule_conf=0.5, llm_conf=0.9, behavior="task_planning") == 0.7  # (0.5+0.9)/2
    assert conf.combine(detector="rule+llm", evidence_type="user_text", rule_conf=0.9, llm_conf=1.0, behavior="task_planning") == 0.75
    assert conf.combine(detector="llm", evidence_type="user_text", rule_conf=None, llm_conf=0.9, behavior="problem_definition") == 0.72  # 0.9 × 0.8
    assert conf.combine(detector="llm", evidence_type="user_text", rule_conf=None, llm_conf=1.0, behavior="problem_definition") == 0.75


def test_llm_is_never_more_confident_than_a_pure_fact_rule():
    fact = conf.combine(detector="rule", evidence_type="tool_call", rule_conf=0.9, llm_conf=None, behavior="task_planning")
    llm = conf.combine(detector="llm", evidence_type="user_text", rule_conf=None, llm_conf=1.0, behavior="task_planning")
    assert llm < fact


def test_unknown_detector_rejected():
    with pytest.raises(ValueError):
        conf.combine(detector="magic", evidence_type="user_text", rule_conf=0.5, llm_conf=0.5, behavior="x")
