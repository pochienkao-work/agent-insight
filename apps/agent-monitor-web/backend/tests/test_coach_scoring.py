"""效率指標與維度分數（FR-201、FR-202）：公式、資料不足、重新正規化、可重現、不使用用量當分數。"""
from __future__ import annotations

import inspect
import json
from datetime import datetime, timedelta, timezone

import psycopg
import pytest
from fastapi.testclient import TestClient

from app import security
from app.coach import scoring
from app.coach.analysis import TaskFeature
from app.coach.evidence import EvidenceResult, EvidenceRow
from tests.conftest import add_machine, insert_user, login, new_session

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD
T0 = datetime(2026, 11, 1, 12, 0, tzinfo=timezone.utc)
AS_OF = datetime(2026, 11, 2, 12, 0, tzinfo=timezone.utc)


# ---------------------------------------------------------------- 建構測資的小工具

def task(sid, *, user=1, source="claude-code", turns=4, tools=10, ended=None, last_role="assistant", active=600):
    return TaskFeature(user, source, sid, T0, ended or T0 + timedelta(minutes=10), turns, 4, 2, tools, 0,
                       {"f_user": True, "f_multi": turns >= 2, "f_asst": True, "f_tool": tools >= 1, "f_file": False, "f_model": True},
                       last_role=last_role, active_seconds=active)


def ev(tasks, evals=(), present=(), conf=0.8):
    """evals: (behavior, basis, {session_id…}|None 全部)；present: (behavior, {session_id…})"""
    r = EvidenceResult()
    for behavior, basis, sids in evals:
        for t in tasks:
            if sids is None or t.session_id in sids:
                r.evals[(t.session_id, behavior)] = (t.user_id, t.source, basis)
    for behavior, sids in present:
        for sid in sids:
            t = next(x for x in tasks if x.session_id == sid)
            r.rows.append(EvidenceRow(t.user_id, t.source, sid, None, 1, None, "user_text", behavior, "觀察到x", conf, "rule", "k", None, None))
    return r


def score_of(res, dim, uid=1):
    return next(s for s in res.scores if s.user_id == uid and s.dimension == dim)


def metric_of(res, name, source="all", uid=1):
    return next(m for m in res.metrics if m.user_id == uid and m.metric == name and m.source == source)


def ten_tasks(n=10, **kw):
    return [task(f"s{i}", **kw) for i in range(n)]


ALL_B = ["problem_definition", "context_building", "decomposition", "critical_thinking", "decision_making", "requirement_refinement",
         "task_planning", "result_verification", "rework", "skill_invocation", "delegation"]


# ---------------------------------------------------------------- 行為子分數與維度

def test_subscore_is_rate_over_target_capped_at_100_and_rework_is_inverted():
    ts = ten_tasks()
    present = [("task_planning", {f"s{i}" for i in range(2)}),            # 2/10 = 0.2 → 0.2/0.5 = 40
               ("result_verification", {f"s{i}" for i in range(10)}),      # 10/10 → 超過目標，封頂 100
               ("rework", {f"s{i}" for i in range(2)})]                     # 0.2 / ceiling 0.5 → 100 × (1 − 0.4) = 60
    res = scoring.compute(ts, ev(ts, [(b, "llm", None) for b in ("task_planning", "result_verification", "rework")], present), None, AS_OF)
    comps = {c["behavior"]: c for c in score_of(res, "working").components}
    assert comps["task_planning"]["rate"] == 0.2 and comps["task_planning"]["subScore"] == 40.0
    assert comps["result_verification"]["rate"] == 1.0 and comps["result_verification"]["subScore"] == 100.0
    assert comps["rework"]["rate"] == 0.2 and comps["rework"]["subScore"] == 60.0 and comps["rework"]["direction"] == "down"
    s = score_of(res, "working")
    assert s.status == "ok" and s.score == round((40 + 100 + 60) / 3, 1) and s.calibration if hasattr(s, "calibration") else True


def test_dimension_uses_only_usable_components_and_keeps_details():
    ts = ten_tasks()
    # 只有 skill_invocation 有足夠可評估任務；delegation 沒有評估 → 不納入（不是 0 分）
    res = scoring.compute(ts, ev(ts, [("skill_invocation", "fact", None)], [("skill_invocation", {"s0", "s1", "s2", "s3"})]), None, AS_OF)
    s = score_of(res, "collaboration")
    comps = {c["behavior"]: c for c in s.components}
    assert comps["skill_invocation"]["usedInScore"] and comps["skill_invocation"]["subScore"] == 100.0  # 0.4/0.4
    assert comps["delegation"]["usedInScore"] is False and comps["delegation"]["subScore"] is None and comps["delegation"]["status"] == "no_data"
    # 覆蓋率 = (1.0 + 0.0) / 2 = 0.5，剛好達門檻 → 有分數，且只由 skill_invocation 決定
    assert s.coverage == 0.5 and s.status == "ok" and s.score == 100.0
    assert s.evidence_count == 4


def test_below_coverage_threshold_is_insufficient_not_zero():
    ts = ten_tasks()
    res = scoring.compute(ts, ev(ts, [("task_planning", "llm", None)], [("task_planning", {"s0"})]), None, AS_OF)  # working 只有 1/3 行為被評估
    s = score_of(res, "working")
    assert s.status == "insufficient" and s.score is None and "覆蓋率" in s.reason and "LLM" in s.reason
    assert round(s.coverage, 4) == round(1 / 3, 4)


def test_too_few_tasks_is_insufficient():
    ts = ten_tasks(4)
    res = scoring.compute(ts, ev(ts, [(b, "fact", None) for b in ALL_B]), None, AS_OF)
    assert all(score_of(res, d).status == "insufficient" and "任務數 4" in score_of(res, d).reason for d in ("thinking", "working", "collaboration"))
    assert score_of(res, "overall").status == "insufficient"


def test_fallback_is_excluded_unless_weighted_in():
    ts = ten_tasks()
    evals = [(b, "fallback", None) for b in ("task_planning", "result_verification", "rework")]
    present = [("task_planning", {"s0", "s1", "s2", "s3", "s4"}), ("result_verification", {"s0", "s1", "s2", "s3", "s4"})]
    off = scoring.compute(ts, ev(ts, evals, present), None, AS_OF)
    s = score_of(off, "working")
    assert s.status == "insufficient" and "LLM" in s.reason
    assert all(c["fallbackTasks"] == 10 and c["weight"] == 0 and "需要 LLM" in c["reason"] for c in s.components)
    on = scoring.compute(ts, ev(ts, evals, present), {"fallback_weight": 1.0}, AS_OF)
    assert score_of(on, "working").status == "ok"


def test_overall_needs_at_least_two_dimensions_and_renormalizes_when_one_is_missing():
    ts = ten_tasks()
    # 只有 collaboration 有足夠資料 → 不產生整體分數（避免單一維度被誤讀為整體能力）
    only_one = scoring.compute(ts, ev(ts, [("skill_invocation", "fact", None), ("delegation", "fact", None)], [("skill_invocation", {"s0", "s1", "s2", "s3"}), ("delegation", {"s0", "s1"})]), None, AS_OF)
    assert score_of(only_one, "collaboration").status == "ok" and score_of(only_one, "thinking").status == "insufficient"
    o = score_of(only_one, "overall")
    assert o.status == "insufficient" and o.score is None and "1/3" in o.reason and "至少需要 2" in o.reason
    assert [x["included"] for x in o.components] == [False, False, True]
    # 兩個維度有資料、一個缺 → 等權平均並重新正規化、標示缺的維度
    evals = [(b, "llm", None) for b in ("task_planning", "result_verification", "rework")] + [("skill_invocation", "fact", None), ("delegation", "fact", None)]
    present = [("task_planning", {f"s{i}" for i in range(5)}), ("result_verification", {f"s{i}" for i in range(5)}),
               ("skill_invocation", {"s0", "s1", "s2", "s3"}), ("delegation", {"s0", "s1"})]
    res = scoring.compute(ts, ev(ts, evals, present), None, AS_OF)
    w, c, o = score_of(res, "working"), score_of(res, "collaboration"), score_of(res, "overall")
    assert w.status == "ok" and c.status == "ok" and score_of(res, "thinking").status == "insufficient"
    assert o.status == "ok" and o.score == round((w.score + c.score) / 2, 1) and "2/3" in o.reason
    assert all(x["reason"] for x in o.components if not x["included"])
    # 門檻可由規則集調整
    lax = scoring.compute(ts, ev(ts, [("skill_invocation", "fact", None), ("delegation", "fact", None)], [("skill_invocation", {"s0", "s1", "s2", "s3"})]), {"min_dimensions_for_overall": 1}, AS_OF)
    assert score_of(lax, "overall").status == "ok"


def test_overall_equal_weight_average_of_ok_dimensions():
    ts = ten_tasks()
    everything = [(b, "llm", None) for b in ALL_B]
    present = [(b, {f"s{i}" for i in range(10)}) for b in ALL_B if b != "rework"]  # rework 沒有出現 → 該項 100
    res = scoring.compute(ts, ev(ts, everything, present), None, AS_OF)
    d = {x: score_of(res, x) for x in ("thinking", "working", "collaboration", "overall")}
    assert all(d[k].status == "ok" for k in d)
    assert d["thinking"].score == 100.0 and d["working"].score == 100.0 and d["collaboration"].score == 100.0 and d["overall"].score == 100.0
    assert d["overall"].reason is None


def test_task_class_filters_exclude_trivial_tasks():
    trivial = [task(f"t{i}", turns=1, tools=0) for i in range(8)]
    substantive = [task(f"s{i}", turns=3, tools=6) for i in range(6)]
    ts = trivial + substantive
    res = scoring.compute(ts, ev(ts, [("task_planning", "llm", None)], [("task_planning", {"t0", "t1", "t2"})]), None, AS_OF)
    c = {x["behavior"]: x for x in score_of(res, "working").components}["task_planning"]
    assert c["classTasks"] == 6 and c["weight"] == 6 and c["presentTasks"] == 0  # 單輪、無工具的任務不納入分母，也不因此被扣分
    c2 = {x["behavior"]: x for x in score_of(res, "thinking").components}["problem_definition"]
    assert c2["classTasks"] == 14  # problem_definition 適用全部任務


def test_present_requires_minimum_confidence():
    ts = ten_tasks()
    low = scoring.compute(ts, ev(ts, [("task_planning", "llm", None)], [("task_planning", {"s0"})], conf=0.29), None, AS_OF)
    hi = scoring.compute(ts, ev(ts, [("task_planning", "llm", None)], [("task_planning", {"s0"})], conf=0.3), None, AS_OF)
    pick = lambda r: {x["behavior"]: x for x in score_of(r, "working").components}["task_planning"]["presentTasks"]  # noqa: E731
    assert pick(low) == 0 and pick(hi) == 1


def test_scores_are_per_user_and_independent():
    a = [task(f"a{i}", user=1) for i in range(6)]
    b = [task(f"b{i}", user=2) for i in range(6)]
    ts = a + b
    res = scoring.compute(ts, ev(ts, [("skill_invocation", "fact", None), ("delegation", "fact", None)], [("skill_invocation", {"a0", "a1", "a2"})]), None, AS_OF)
    ca = {c["behavior"]: c for c in score_of(res, "collaboration", 1).components}["skill_invocation"]
    cb = {c["behavior"]: c for c in score_of(res, "collaboration", 2).components}["skill_invocation"]
    assert ca["rate"] == 0.5 and cb["rate"] == 0.0 and score_of(res, "collaboration", 2).status == "ok"  # 沒用 Skill 的人是 0 比率 → 0 分（有被可靠評估），不是資料不足


# ---------------------------------------------------------------- 口徑與可重現

def test_scoring_never_reads_token_cost_or_prompt_counts():
    src = inspect.getsource(scoring)
    code = "\n".join(l for l in src.splitlines() if not l.strip().startswith(("#", '"""')))
    for forbidden in ("public.usage", "input_tokens", "output_tokens", "cost", "model_price"):
        assert forbidden not in code, forbidden
    assert "usage" not in inspect.signature(scoring.compute).parameters


def test_results_are_deterministic_and_order_independent():
    ts = ten_tasks()
    e = ev(ts, [(b, "llm", None) for b in ALL_B], [("task_planning", {"s0", "s3"})])
    r1 = scoring.compute(ts, e, None, AS_OF)
    r2 = scoring.compute(list(reversed(ts)), e, None, AS_OF)
    dump = lambda r: json.dumps([(s.dimension, s.score, s.status, s.coverage, s.components) for s in r.scores] + [(m.metric, m.source, m.value) for m in r.metrics], default=str)  # noqa: E731
    assert dump(r1) == dump(r2) and dump(r1) == dump(scoring.compute(ts, e, None, AS_OF))


def test_params_merge_overrides_only_given_keys():
    p = scoring.merged_params({"min_tasks": 9, "targets": {"task_planning": 0.9}})
    assert p["min_tasks"] == 9 and p["coverage_threshold"] == 0.5
    assert p["targets"]["task_planning"] == 0.9 and p["targets"]["result_verification"] == 0.5
    ts = ten_tasks()
    res = scoring.compute(ts, ev(ts, [("task_planning", "llm", None)], [("task_planning", {"s0", "s1", "s2", "s3", "s4"})]), {"targets": {"task_planning": 1.0}}, AS_OF)
    assert {c["behavior"]: c for c in score_of(res, "working").components}["task_planning"]["subScore"] == 50.0


# ---------------------------------------------------------------- 效率指標

def test_avg_iterations_and_duration_are_measured_and_per_source():
    ts = [task("a", turns=2, active=100), task("b", turns=4, active=300), task("c", turns=6, active=0, source="codex"), task("d", turns=8, active=None, source="codex")]
    res = scoring.compute(ts, ev(ts), None, AS_OF)
    m = metric_of(res, "avg_iterations")
    assert m.value == 5.0 and m.numerator == 20 and m.denominator == 4 and m.basis == "measured"
    assert metric_of(res, "avg_iterations", "codex").value == 7.0
    d = metric_of(res, "task_duration_median_s")
    assert d.value == 200.0 and d.sample_n == 2  # 0 與 None 不納入
    assert metric_of(res, "task_duration_median_s", "codex").value is None and "沒有可計算" in metric_of(res, "task_duration_median_s", "codex").reason
    assert {m.source for m in res.metrics} == {"all", "claude-code", "codex"}


def test_completion_proxy_counts_only_idle_tasks_and_is_marked_inferred():
    old = AS_OF - timedelta(days=1)
    recent = AS_OF - timedelta(minutes=30)   # 距資料集最新時間 < 2 小時：還在進行中，不納入
    ts = [task("a", ended=old, last_role="assistant"), task("b", ended=old, last_role="user"), task("c", ended=old, last_role="assistant"), task("d", ended=recent, last_role="user")]
    m = metric_of(scoring.compute(ts, ev(ts), None, AS_OF), "task_completion")
    assert m.value == round(2 / 3, 4) and m.denominator == 3 and m.basis == "inferred"
    none_idle = metric_of(scoring.compute([task("x", ended=recent)], ev([task("x")]), None, AS_OF), "task_completion")
    assert none_idle.value is None and "閒置" in none_idle.reason
    assert metric_of(scoring.compute(ts, ev(ts), None, None), "task_completion").value is None


def test_verification_rework_first_pass_need_reliable_evaluation():
    ts = ten_tasks()
    # 沒有任何可靠評估（例如 LLM 停用）→ 資料不足，原因指向 LLM
    res = scoring.compute(ts, ev(ts, [("result_verification", "fallback", None), ("rework", "fallback", None)]), None, AS_OF)
    for name in ("verification_rate", "rework_rate", "first_pass_rate"):
        m = metric_of(res, name)
        assert m.value is None and "LLM" in m.reason, name
    # 可靠評估：6/10 有驗證跡象；2/10 返工；首次通過需同時評估返工與需求修正
    e = ev(ts, [("result_verification", "llm", None), ("rework", "llm", None), ("requirement_refinement", "llm", None)],
           [("result_verification", {f"s{i}" for i in range(6)}), ("rework", {"s0", "s1"}), ("requirement_refinement", {"s1", "s2"})])
    res = scoring.compute(ts, e, None, AS_OF)
    assert metric_of(res, "verification_rate").value == 0.6 and metric_of(res, "rework_rate").value == 0.2
    fp = metric_of(res, "first_pass_rate")
    assert fp.value == 0.7 and fp.numerator == 7 and fp.denominator == 10  # s0、s1、s2 其中有返工或修正 → 7/10 沒有
    assert fp.basis == "inferred"


def test_every_metric_reports_sample_basis_and_reason_when_null():
    ts = ten_tasks()
    for m in scoring.compute(ts, ev(ts), None, AS_OF).metrics:
        assert m.basis in ("measured", "inferred")
        if m.value is None:
            assert m.reason, m.metric


# ---------------------------------------------------------------- 資料庫：持久化、API、授權、不受用量影響

@pytest.fixture()
def admin(client):
    c = TestClient(client.app)
    assert login(c, "admin", ADMIN_PW).status_code == 200
    return c


@pytest.fixture()
def alice_with_history(client, rich_session):
    uid = insert_user(client, "alice", "alice-pw")
    add_machine(client, uid, "HOST-A", "alice")
    sids = []
    for i in range(6):
        tools = [(2, "Bash", None, None)] * 10
        if i < 2:
            tools.append((2, "Skill", None, "code-reviewer"))
        if i == 0:
            tools.append((2, "Task", None, None))
        sids.append(rich_session(
            "HOST-A", "alice",
            [("user", f"第 {i} 個任務，請先規劃"), ("assistant", "ok", {"model": "m1"}), ("user", "繼續"), ("assistant", "完成", {"model": "m1"}),
             ("user", "再調整"), ("assistant", "好", {"model": "m1"}), ("user", "謝謝")],
            tools=tools,
        ))
    return uid, sids


def _run(admin):
    now = datetime.now(timezone.utc)
    r = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json={"periodFrom": (now - timedelta(days=7)).isoformat(), "periodTo": (now + timedelta(days=1)).isoformat()})
    assert r.status_code == 202 and r.json()["status"] == "succeeded", r.text
    return r.json()


def _rows(client, sql, params=()):
    with client.app.state.pools.write.connection() as conn:
        return conn.execute(sql, params).fetchall()


def test_collaboration_scores_without_llm_and_thinking_working_are_insufficient(client, admin, alice_with_history):
    uid, sids = alice_with_history
    run = _run(admin)
    assert run["stats"]["scoreFormula"] == "s1" and run["stats"]["scores"]["insufficient"] >= 2
    ca = new_session(client, "alice", "alice-pw")
    body = ca.get("/api/coach/me/scores").json()
    by = {s["dimension"]: s for s in body["scores"]}
    assert [s["dimension"] for s in body["scores"]] == ["thinking", "working", "collaboration", "overall"]
    assert body["calibration"] == "uncalibrated" and "不得單獨作為考核" in body["disclaimer"]
    # LLM 停用 → B／C 層行為無法可靠評估 → 思考與工作模式資料不足（不是 0 分）
    for d in ("thinking", "working"):
        assert by[d]["status"] == "insufficient" and by[d]["score"] is None and "LLM" in by[d]["reason"]
    # A 層（Skill、委派）是事實，可計分：6 個複雜任務中 2 個用 Skill、1 個有委派
    c = by["collaboration"]
    comps = {x["behavior"]: x for x in c["components"]}
    assert c["status"] == "ok" and comps["skill_invocation"]["presentTasks"] == 2 and comps["delegation"]["presentTasks"] == 1
    assert comps["skill_invocation"]["subScore"] == 83.3 and comps["delegation"]["subScore"] == 83.3 and c["score"] == 83.3
    assert by["overall"]["status"] == "insufficient" and by["overall"]["score"] is None and "1/3" in by["overall"]["reason"]  # 只有 1 個維度 → 不產生整體分數
    # 逐項可追溯到證據：每個計分行為都有對應的 coach_task_eval 與 coach_evidence
    evs = _rows(client, "SELECT count(*) FROM coach_evidence WHERE run_id = %s AND user_id = %s AND behavior = 'skill_invocation' AND confidence >= 0.3", (run["id"], uid))
    assert evs[0][0] >= 2
    assert _rows(client, "SELECT count(*) FROM coach_task_eval WHERE run_id = %s AND user_id = %s AND behavior = 'skill_invocation' AND basis = 'fact'", (run["id"], uid))[0][0] == 7  # 6 個建立的 session + seed 的 alice session


def test_metrics_are_stored_and_returned_with_reasons(client, admin, alice_with_history):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    mets = {(m["source"], m["metric"]): m for m in ca.get("/api/coach/me/scores").json()["metrics"]}
    assert mets[("all", "avg_iterations")]["value"] == round(26 / 7, 4)  # 6 個 4 輪 + seed 的 2 輪 and mets[("all", "avg_iterations")]["basis"] == "measured"
    assert mets[("all", "task_duration_median_s")]["value"] is not None
    for name in ("verification_rate", "rework_rate", "first_pass_rate"):
        assert mets[("all", name)]["value"] is None and "LLM" in mets[("all", name)]["reason"]
    assert all(m["formulaVersion"] == "m1" for m in mets.values())
    assert ("claude-code", "avg_iterations") in mets


def test_scores_use_llm_backed_behaviors_when_available(client, admin, alice_with_history, monkeypatch):
    from app.coach import batch
    from tests.test_coach_llm import Stub

    r = admin.put("/api/admin/coach/llm", json={"enabled": True, "tiers": {"local": {"base_url": "http://127.0.0.1:9", "model": "stub-model"}}})
    assert r.status_code == 200
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda t, c: Stub())
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    by = {s["dimension"]: s for s in ca.get("/api/coach/me/scores").json()["scores"]}
    assert all(by[d]["status"] == "ok" for d in ("thinking", "working", "collaboration", "overall"))
    for s in by.values():
        assert 0 <= s["score"] <= 100 and s["formulaVersion"] == "s1"
        for c in s.get("components", []):
            if c.get("subScore") is not None:
                assert 0 <= c["subScore"] <= 100
    assert by["thinking"]["coverage"] >= 0.5 and by["overall"]["reason"] is None


def test_scores_do_not_change_with_token_usage(client, admin, alice_with_history):
    uid, sids = alice_with_history
    run1 = _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    before = ca.get("/api/coach/me/scores").json()

    def strip(b):
        return json.dumps([(s["dimension"], s["score"], s["status"], s["components"]) for s in b["scores"]] + [(m["metric"], m["value"]) for m in b["metrics"]], default=str)

    with psycopg.connect(client.settings.conninfo()) as conn:  # 對這位使用者的所有回應灌入極大的 token 用量
        conn.execute(
            "INSERT INTO public.usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens) "
            "SELECT m.id, 900000000, 900000000, 0, 0 FROM public.message m WHERE m.session_id = ANY(%s) AND m.role = 'assistant'", (sids,)
        )
        conn.commit()
    try:
        admin.post(f"/api/admin/coach/runs/{run1['id']}/rerun", params={"wait": "true"})
        assert strip(ca.get("/api/coach/me/scores").json()) == strip(before)
    finally:
        with psycopg.connect(client.settings.conninfo()) as conn:
            conn.execute("DELETE FROM public.usage WHERE message_id IN (SELECT id FROM public.message WHERE session_id = ANY(%s))", (sids,))
            conn.commit()


def test_rerun_reproduces_scores_and_metrics(client, admin, alice_with_history):
    run1 = _run(admin)

    def snap(rid):
        sc = _rows(client, "SELECT user_id, dimension, score, status, reason, tasks, evidence_count, coverage, components FROM coach_score WHERE run_id=%s ORDER BY user_id, dimension", (rid,))
        me = _rows(client, "SELECT user_id, source, metric, value, numerator, denominator, sample_n, basis, reason FROM coach_metric WHERE run_id=%s ORDER BY user_id, source, metric", (rid,))
        ev_ = _rows(client, "SELECT user_id, session_id, behavior, basis, present, max_confidence FROM coach_task_eval WHERE run_id=%s ORDER BY user_id, session_id, behavior", (rid,))
        return sc, me, ev_

    before = snap(run1["id"])
    run2 = admin.post(f"/api/admin/coach/runs/{run1['id']}/rerun", params={"wait": "true"}).json()
    assert snap(run2["id"]) == before and before[0] and before[1] and before[2]
    assert _rows(client, "SELECT count(*) FROM coach_score WHERE run_id = %s", (run1["id"],))[0][0] == 0  # 舊批次已被取代


def test_score_constraints_in_database(client, admin, alice_with_history):
    run = _run(admin)
    uid = alice_with_history[0]
    for bad in ("INSERT INTO coach_score (run_id, user_id, dimension, score, status, tasks, formula_version) VALUES (%s,%s,'overall',NULL,'ok',1,'x')",
                "INSERT INTO coach_score (run_id, user_id, dimension, score, status, tasks, formula_version) VALUES (%s,%s,'overall',50,'insufficient',1,'x')",
                "INSERT INTO coach_score (run_id, user_id, dimension, score, status, tasks, formula_version) VALUES (%s,%s,'bogus',50,'ok',1,'x')",
                "INSERT INTO coach_score (run_id, user_id, dimension, score, status, tasks, formula_version) VALUES (%s,%s,'working',150,'ok',1,'x')"):
        with pytest.raises(psycopg.errors.Error):
            with client.app.state.pools.write.connection() as conn:
                conn.execute(bad, (run["id"], uid))


def test_scores_api_permissions_and_audit(client, admin, alice_with_history):
    uid, _ = alice_with_history
    bob = insert_user(client, "bob", "bob-pw")
    add_machine(client, bob, "HOST-A", "bob")
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    cb = new_session(client, "bob", "bob-pw")
    assert ca.get(f"/api/coach/subjects/{uid}/scores").status_code == 200
    assert cb.get(f"/api/coach/subjects/{uid}/scores").status_code == 403
    assert cb.get("/api/coach/subjects/99999/scores").status_code == 403
    assert admin.get(f"/api/coach/subjects/{uid}/scores").status_code == 200
    assert admin.get("/api/coach/subjects/99999/scores").status_code == 404
    assert TestClient(client.app).get("/api/coach/me/scores").status_code == 401
    # bob 看不到 alice 的資料，只看到自己的
    mine = cb.get("/api/coach/me/scores").json()
    assert mine["subjectCode"] != ca.get("/api/coach/me/scores").json()["subjectCode"]
    log = admin.get("/api/admin/coach/access-log", params={"action": "subject.scores"}).json()
    assert any(not e["allowed"] for e in log) and any(e["allowed"] for e in log)


def test_scoring_method_doc_is_public_to_logged_in_users(client, alice_with_history):
    ca = new_session(client, "alice", "alice-pw")
    doc = ca.get("/api/coach/scoring-method").json()
    assert doc["formulaVersion"] == "s1" and doc["calibration"] == "uncalibrated"
    assert any("不使用 token" in p for p in doc["principles"])
    assert set(doc["dimensions"]) == {"thinking", "working", "collaboration"}
    assert {d["behavior"] for d in doc["dimensions"]["working"]} == {"task_planning", "result_verification", "rework"}
    assert doc["targets"]["task_planning"] == 0.5 and doc["notCovered"]
    assert TestClient(client.app).get("/api/coach/scoring-method").status_code == 401


def test_users_without_tasks_have_no_scores(client, admin, alice_with_history):
    insert_user(client, "dave", "dave-pw")
    _run(admin)
    cd = new_session(client, "dave", "dave-pw")
    body = cd.get("/api/coach/me/scores").json()
    assert body["scores"] == [] and body["metrics"] == [] and body["run"]["status"] == "succeeded"
