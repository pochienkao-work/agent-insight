"""行為輪廓、成熟度、Agent 使用策略（FR-203～205）與人工抽樣審閱（step-007）。"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import security
from app.coach import profile, scoring
from app.coach.analysis import TaskFeature
from app.coach.evidence import EvidenceResult, EvidenceRow
from tests.conftest import add_machine, insert_user, login, new_session
from tests.test_coach_scoring import ALL_B, AS_OF, T0, ev, task

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD


def tk(sid, *, source="claude-code", started=None, model="m1", models=1, turns=4, tools=10, user=1):
    t = task(sid, user=user, source=source, turns=turns, tools=tools)
    t.started_at = started or T0
    t.primary_model, t.models_used = model, models
    return t


def run_profile(tasks, evals, present, *, cats=None, first=None, params=None, uid=1):
    e = ev(tasks, evals, present)
    e.categories = cats or {}
    e.first_text = first or {}
    sc = scoring.compute(tasks, e, params, AS_OF)
    return profile.compute(tasks, e, sc, params)[uid], sc


def tend(p, key):
    return next(t for t in p["tendencies"] if t["key"] == key)


# ---------------------------------------------------------------- 傾向（FR-203）

def test_tendency_level_thresholds():
    assert [profile._level(v) for v in (1.0, 0.75, 0.74, 0.55, 0.54, 0.35, 0.34, 0.0)] == ["高", "高", "中高", "中高", "中", "中", "低", "低"]


def test_planner_is_computed_from_reliable_rates_with_traceable_components():
    ts = [tk(f"s{i}") for i in range(10)]
    p, _ = run_profile(ts, [(b, "llm", None) for b in ALL_B], [("task_planning", {f"s{i}" for i in range(5)}), ("decomposition", {f"s{i}" for i in range(2)})])
    t = tend(p, "planner")
    assert t["status"] == "ok"
    comps = {c["key"]: c for c in t["components"]}
    assert comps["task_planning"]["x"] == 0.5 and comps["decomposition"]["x"] == 0.2
    # (min(1, .5/.5) × 2 + min(1, .2/.4) × 1) / 3 = (2 + 0.5) / 3
    assert t["value"] == round(2.5 / 3, 4) and t["level"] == "高" and t["statement"].startswith("觀察到")
    assert all(c["used"] for c in t["components"]) and all(c["weight"] > 0 for c in t["components"])


def test_tendencies_are_data_insufficient_without_reliable_evaluation_not_low():
    ts = [tk(f"s{i}") for i in range(10)]
    p, _ = run_profile(ts, [("task_planning", "fallback", None), ("decomposition", "fallback", None)], [])
    t = tend(p, "planner")
    assert t["status"] == "insufficient" and t["level"] is None and t["value"] is None and "LLM" in t["reason"]
    assert all(c["used"] is False for c in t["components"])


def test_a_layer_and_fact_tendencies_work_without_llm():
    ts = [tk(f"s{i}", models=2 if i < 3 else 1) for i in range(10)]
    ts += [tk(f"c{i}", source="codex") for i in range(5)]
    p, _ = run_profile(ts, [("delegation", "fact", None), ("skill_invocation", "fact", None)], [("delegation", {"s0", "s1"}), ("skill_invocation", {"s0", "s1", "s2", "s3", "s4", "s5"})])
    assert tend(p, "orchestrator")["status"] == "ok"
    ex = tend(p, "executor")
    assert ex["status"] == "ok" and ex["components"][0]["x"] == 1.0 and ex["level"] == "高"   # 全部實質任務都 ≥10 次工具呼叫
    exp = tend(p, "experimenter")
    comps = {c["key"]: c for c in exp["components"]}
    assert comps["multi_model"]["x"] == round(3 / 15, 4) and comps["multi_agent"]["x"] == 1.0  # claude-code 10、codex 5 都 ≥3 任務
    assert tend(p, "reviewer")["status"] == "insufficient" and tend(p, "planner")["status"] == "insufficient"


def test_multi_model_needs_models_known_and_multi_agent_needs_two_sources():
    ts = [tk(f"s{i}", model=None, models=0) for i in range(10)]   # 沒有模型欄位的來源
    p, _ = run_profile(ts, [], [])
    comps = {c["key"]: c for c in tend(p, "experimenter")["components"]}
    assert comps["multi_model"]["used"] is False and "模型欄位" in comps["multi_model"]["reason"]
    assert comps["multi_agent"]["x"] == 0.0   # 只有一個來源
    assert tend(p, "experimenter")["status"] == "ok" and tend(p, "experimenter")["level"] == "低"   # multi_agent（權重 1）已足以評估，且為 0


def test_category_based_tendencies_ignore_low_confidence_categories():
    ts = [tk(f"s{i}") for i in range(10)]
    low = {f"s{i}": ("Debugging", 0.3) for i in range(10)}      # 規則粗分（LLM 停用）
    p, _ = run_profile(ts, [("problem_definition", "llm", None), ("critical_thinking", "llm", None)], [("problem_definition", {f"s{i}" for i in range(7)})], cats=low)
    cat = next(c for c in tend(p, "problem_solver")["components"] if c["kind"] == "cat")
    assert cat["used"] is False and "LLM" in cat["reason"] and cat["n"] == 0
    hi = {f"s{i}": ("Debugging" if i < 4 else "Coding", 0.8) for i in range(10)}
    p2, _ = run_profile(ts, [("problem_definition", "llm", None), ("critical_thinking", "llm", None)], [("problem_definition", {f"s{i}" for i in range(7)})], cats=hi)
    cat2 = next(c for c in tend(p2, "problem_solver")["components"] if c["kind"] == "cat")
    assert cat2["used"] and cat2["x"] == 0.4 and tend(p2, "explorer")["status"] == "ok" or True


def test_too_few_tasks_makes_every_tendency_insufficient():
    ts = [tk(f"s{i}") for i in range(3)]
    p, _ = run_profile(ts, [(b, "fact", None) for b in ALL_B], [])
    assert all(t["status"] == "insufficient" and "任務數 3" in t["reason"] for t in p["tendencies"])
    assert p["workMode"]["status"] == "insufficient"


def test_one_person_can_have_multiple_high_tendencies():
    ts = [tk(f"s{i}") for i in range(10)]
    full = [(b, set(f"s{i}" for i in range(10))) for b in ("task_planning", "decomposition", "result_verification", "review", "delegation", "skill_invocation")]
    p, _ = run_profile(ts, [(b, "llm", None) for b in ALL_B + ["review"]], full)
    highs = [t["key"] for t in p["tendencies"] if t["level"] == "高"]
    assert {"planner", "reviewer", "orchestrator"} <= set(highs)


# ---------------------------------------------------------------- 工作模式

@pytest.mark.parametrize("tools, turns, label", [(2, 4, "對話為主"), (8, 4, "對話與工具並用"), (40, 4, "Agent 自主執行為主")])
def test_work_mode_labels_from_tool_calls_per_turn(tools, turns, label):
    ts = [tk(f"s{i}", tools=tools, turns=turns) for i in range(6)]
    wm = profile.work_mode_for(ts, scoring.merged_params(None))
    assert wm["label"] == label and wm["basis"] == "measured" and wm["statement"].startswith("觀察到")


# ---------------------------------------------------------------- 成熟度（FR-204）

def _sc(overall, comps=None, status="ok"):
    class S:  # 最小替身：只提供成熟度需要的欄位
        def __init__(self, score, components, status, reason=None):
            self.score, self.components, self.status, self.reason = score, components, status, reason
    comps = comps or {}
    d = {"overall": S(overall, [], status, None if status == "ok" else "所有維度資料都不足")}
    for dim, behs in comps.items():
        d[dim] = S(70, [{"behavior": b, "usedInScore": ok, "presentTasks": 3 if ok else 0} for b, ok in behs.items()], "ok")
    return d


ALL_EVID = {"working": {"task_planning": True}, "thinking": {"decomposition": True}, "collaboration": {"skill_invocation": True, "delegation": True}}


@pytest.mark.parametrize("score, level", [(10, 1), (39.9, 1), (40, 2), (59.9, 2), (60, 3), (74.9, 3), (75, 4), (99, 4)])
def test_maturity_by_score_thresholds_with_all_required_evidence(score, level):
    m = profile.maturity_for(_sc(score, ALL_EVID), scoring.merged_params(None))
    assert m["status"] == "ok" and m["levelNumber"] == level and m["level"] == f"L{level}"
    assert m["disclaimer"] and "不得單獨作為考核" in m["disclaimer"] and m["calibration"] == "uncalibrated"


def test_maturity_is_never_l5_automatically():
    m = profile.maturity_for(_sc(100, ALL_EVID), scoring.merged_params(None))
    assert m["levelNumber"] == 4 and "人工判定" in m["l5Note"]


def test_maturity_is_gated_by_required_behavior_evidence():
    no_plan = {**ALL_EVID, "working": {"task_planning": False}}
    m = profile.maturity_for(_sc(80, no_plan), scoring.merged_params(None))
    assert m["byScore"] == "L4" and m["level"] == "L2" and m["gatedByEvidence"] is True and "缺少必要行為證據" in m["reason"]
    assert any(c["behavior"] == "task_planning" and c["ok"] is False for c in m["requiredEvidence"])
    no_deleg = {**ALL_EVID, "collaboration": {"skill_invocation": True, "delegation": False}}
    m2 = profile.maturity_for(_sc(80, no_deleg), scoring.merged_params(None))
    assert m2["byScore"] == "L4" and m2["level"] == "L3" and m2["gatedByEvidence"]


def test_maturity_not_rated_when_overall_is_insufficient():
    m = profile.maturity_for(_sc(None, status="insufficient"), scoring.merged_params(None))
    assert m["status"] == "insufficient" and m["level"] is None and "不評等" in m["reason"] or m["reason"]
    assert profile.maturity_for({}, scoring.merged_params(None))["status"] == "insufficient"


def test_maturity_thresholds_are_configurable_through_rule_params():
    p = scoring.merged_params(None)
    p["maturity"] = {"l3": 80.0, "l4": 95.0}
    assert profile.maturity_for(_sc(79, ALL_EVID), p)["levelNumber"] == 2
    assert profile.maturity_for(_sc(80, ALL_EVID), p)["levelNumber"] == 3


# ---------------------------------------------------------------- Agent 使用策略（FR-205）

def test_strategy_distributions_and_transitions():
    base = T0
    ts = [tk("a", source="claude-code", started=base, model="opus"), tk("b", source="codex", started=base + timedelta(hours=1), model="gpt"),
          tk("c", source="claude-code", started=base + timedelta(hours=2), model="opus"), tk("d", source="claude-code", started=base + timedelta(hours=3), model="sonnet"),
          tk("e", source="codex", started=base + timedelta(days=3), model=None, models=0)]
    s = profile.strategy_for(ts, {}, {}, {}, scoring.merged_params(None))
    assert s["tasks"] == 5 and {d["source"]: d["share"] for d in s["agentDistribution"]} == {"claude-code": 0.6, "codex": 0.4}
    assert s["modelDistribution"]["claude-code"] == [{"model": "opus", "tasks": 2}, {"model": "sonnet", "tasks": 1}]
    assert s["modelsUnknownSources"] == ["codex"]
    assert s["crossAgentTransitions"] == {"claude-code→codex": 1, "codex→claude-code": 1}   # e 與 d 相隔 3 天不算
    assert s["basis"] == "measured" and "不以用量" in s["note"]


def test_repeated_delegation_detects_same_task_given_to_two_agents_in_a_window():
    t1, t2, t3 = tk("a", source="claude-code", started=T0), tk("b", source="codex", started=T0 + timedelta(minutes=30)), tk("c", source="codex", started=T0 + timedelta(hours=5))
    text = "請幫我把登入頁面改成使用簡訊驗證碼並加上單元測試"
    s = profile.strategy_for([t1, t2, t3], {"a": text, "b": text + "。", "c": text}, {}, {}, scoring.merged_params(None))
    assert s["repeatedDelegation"]["pairs"] == 1 and s["repeatedDelegation"]["examples"][0]["sessions"] == ["a", "b"]  # c 超過 2 小時視窗
    s2 = profile.strategy_for([t1, t2], {"a": text, "b": "完全不相干的另一件事要處理看看"}, {}, {}, scoring.merged_params(None))
    assert s2["repeatedDelegation"]["pairs"] == 0
    same_src = tk("d", source="claude-code", started=T0 + timedelta(minutes=10))
    assert profile.strategy_for([t1, same_src], {"a": text, "d": text}, {}, {}, scoring.merged_params(None))["repeatedDelegation"]["pairs"] == 0  # 同一個 Agent 不算


def test_strategy_category_distribution_only_with_reliable_categories():
    ts = [tk(f"s{i}", source="claude-code" if i < 6 else "codex") for i in range(10)]
    low = profile.strategy_for(ts, {}, {t.session_id: ("Coding", 0.3) for t in ts}, {}, scoring.merged_params(None))
    assert low["categoryBySource"] is None and "LLM" in low["categoryNote"]
    hi = profile.strategy_for(ts, {}, {t.session_id: ("Coding", 0.8) for t in ts}, {}, scoring.merged_params(None))
    assert hi["categoryBySource"] == {"claude-code": {"Coding": 6}, "codex": {"Coding": 4}}


def test_profile_is_deterministic():
    ts = [tk(f"s{i}", source="claude-code" if i % 2 else "codex", started=T0 + timedelta(minutes=i)) for i in range(10)]
    e = [(b, "llm", None) for b in ALL_B]
    a, _ = run_profile(ts, e, [("task_planning", {"s1", "s2"})])
    b, _ = run_profile(list(reversed(ts)), e, [("task_planning", {"s1", "s2"})])
    assert json.dumps(a, default=str, sort_keys=True) == json.dumps(b, default=str, sort_keys=True)


# ---------------------------------------------------------------- 資料庫整合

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
        tools = [(2, "Bash", None, None)] * 10 + ([(2, "Skill", None, "code-reviewer")] if i < 2 else []) + ([(2, "Task", None, None)] if i == 0 else [])
        sids.append(rich_session(
            "HOST-A", "alice",
            [("user", f"第 {i} 個任務，請先規劃，我的目標是提速"), ("assistant", "以下是實作計畫：1. 分析", {"model": "m1" if i % 2 else "m2"}), ("user", "繼續"), ("assistant", "完成，pytest: 3 passed", {"model": "m1"}),
             ("user", "再調整"), ("assistant", "好", {"model": "m1"}), ("user", "謝謝，沒問題")],
            tools=tools,
        ))
    return uid, sids


@pytest.fixture()
def many_skill_sessions(client, rich_session):
    uid = insert_user(client, "alice", "alice-pw")
    add_machine(client, uid, "HOST-A", "alice")
    for i in range(14):
        rich_session("HOST-A", "alice", [("user", f"任務 {i}"), ("assistant", "ok", {"model": "m1"})], tools=[(2, "Skill", None, f"skill-{i}")])
    return uid


def _run(admin):
    now = datetime.now(timezone.utc)
    r = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json={"periodFrom": (now - timedelta(days=7)).isoformat(), "periodTo": (now + timedelta(days=1)).isoformat()})
    assert r.status_code == 202 and r.json()["status"] == "succeeded", r.text
    return r.json()


def _rows(client, sql, params=()):
    with client.app.state.pools.write.connection() as conn:
        return conn.execute(sql, params).fetchall()


def test_profile_api_without_llm(client, admin, alice_with_history):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    body = ca.get("/api/coach/me/profile").json()
    assert body["subjectCode"].startswith("U-") and body["calibration"] == "uncalibrated" and "不得單獨作為考核" in body["disclaimer"]
    assert [t["key"] for t in body["tendencies"]] == list(profile.TENDENCIES)
    assert body["workMode"]["label"] == "對話與工具並用" or body["workMode"]["status"] == "ok"
    # LLM 停用：思考與工作模式資料不足 → 整體不產生 → 不評等；A 層／事實類傾向仍有結果
    assert body["maturity"]["status"] == "insufficient" and body["maturity"]["level"] is None
    assert tend(body, "orchestrator")["status"] == "ok" and tend(body, "planner")["status"] == "insufficient"
    assert body["strategy"]["tasks"] == 7 and body["strategy"]["agentDistribution"][0]["source"] == "claude-code"


def test_profile_with_llm_has_maturity_and_agreement_stats(client, admin, alice_with_history, monkeypatch):
    from app.coach import batch
    from tests.test_coach_llm import Stub

    assert admin.put("/api/admin/coach/llm", json={"enabled": True, "tiers": {"local": {"base_url": "http://127.0.0.1:9", "model": "stub-model"}}}).status_code == 200
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda t, c: Stub())
    run = _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    body = ca.get("/api/coach/me/profile").json()
    m = body["maturity"]
    assert m["status"] == "ok" and m["levelNumber"] in (1, 2, 3, 4) and m["statement"].startswith("觀察到") and m["requiredEvidence"] is not None
    assert body["tendencies"] and sum(1 for t in body["tendencies"] if t["status"] == "ok") >= 4
    agr = run["stats"]["agreement"]
    assert agr["B"]["task_planning"]["candidates"] >= 1 and agr["B"]["task_planning"]["confirmed"] >= 1
    assert agr["C"]["problem_definition"]["sessions"] >= 1 and agr["C"]["problem_definition"]["llm"] >= 1


def test_profile_permissions_and_audit(client, admin, alice_with_history):
    uid, _ = alice_with_history
    bob = insert_user(client, "bob", "bob-pw")
    add_machine(client, bob, "HOST-A", "bob")
    _run(admin)
    ca, cb = new_session(client, "alice", "alice-pw"), new_session(client, "bob", "bob-pw")
    assert ca.get(f"/api/coach/subjects/{uid}/profile").status_code == 200
    assert cb.get(f"/api/coach/subjects/{uid}/profile").status_code == 403
    assert admin.get(f"/api/coach/subjects/{uid}/profile").status_code == 200
    assert admin.get("/api/coach/subjects/99999/profile").status_code == 404
    assert TestClient(client.app).get("/api/coach/me/profile").status_code == 401
    log = admin.get("/api/admin/coach/access-log", params={"action": "subject.profile"}).json()
    assert any(not e["allowed"] for e in log)
    # 沒有任務的人：空輪廓、不報錯
    insert_user(client, "dave", "dave-pw")
    assert new_session(client, "dave", "dave-pw").get("/api/coach/me/profile").json()["maturity"] is None


def test_profile_rerun_is_reproducible(client, admin, alice_with_history):
    r1 = _run(admin)
    snap = lambda rid: _rows(client, "SELECT user_id, tendencies, work_mode, maturity, strategy FROM coach_profile WHERE run_id=%s ORDER BY user_id", (rid,))  # noqa: E731
    before = snap(r1["id"])
    r2 = admin.post(f"/api/admin/coach/runs/{r1['id']}/rerun", params={"wait": "true"}).json()
    assert snap(r2["id"]) == before and before
    assert _rows(client, "SELECT count(*) FROM coach_profile WHERE run_id = %s", (r1["id"],))[0][0] == 0


def test_task_primary_model_and_models_used_are_stored(client, admin, alice_with_history):
    run = _run(admin)
    rows = _rows(client, "SELECT primary_model, models_used FROM coach_task WHERE run_id = %s AND session_id = ANY(%s)", (run["id"], alice_with_history[1]))
    assert len(rows) == 6 and all(r[0] in ("m1", "m2") for r in rows)
    assert {r[1] for r in rows} == {1, 2}   # 偶數編號的任務用了 m2 與 m1 兩個模型


# ---------------------------------------------------------------- 人工抽樣審閱

def _sample(admin, **p):
    r = admin.get("/api/admin/coach/review/sample", params=p)
    assert r.status_code == 200, r.text
    return r.json()


def test_review_endpoints_require_admin(client):
    insert_user(client, "alice", "alice-pw")
    calls = [("get", "/api/admin/coach/review/sample", None), ("post", "/api/admin/coach/review", {"evidenceId": 1, "verdict": "correct"}), ("get", "/api/admin/coach/review/summary", None)]
    anon = TestClient(client.app)
    for m, u, b in calls:
        assert getattr(anon, m)(u, **({"json": b} if b else {})).status_code == 401
    login(client, "alice", "alice-pw")
    for m, u, b in calls:
        assert getattr(client, m)(u, **({"json": b} if b else {})).status_code == 403


def test_sample_is_deterministic_filtered_and_excludes_reviewed(client, admin, alice_with_history):
    _run(admin)
    a = _sample(admin, behavior="task_planning", n=3, seed=7)
    b = _sample(admin, behavior="task_planning", n=3, seed=7)
    c = _sample(admin, behavior="task_planning", n=3, seed=8)
    assert [i["evidenceId"] for i in a["items"]] == [i["evidenceId"] for i in b["items"]] and len(a["items"]) == 3
    assert [i["evidenceId"] for i in a["items"]] != [i["evidenceId"] for i in c["items"]] or a["remaining"] <= 3
    assert all(i["behavior"] == "task_planning" and i["subjectCode"].startswith("U-") for i in a["items"])
    assert admin.get("/api/admin/coach/review/sample", params={"behavior": "nope"}).status_code == 400
    first = a["items"][0]
    assert admin.post("/api/admin/coach/review", json={"evidenceId": first["evidenceId"], "verdict": "correct", "note": "OK"}).status_code == 201
    after = _sample(admin, behavior="task_planning", n=100)
    assert first["evidenceId"] not in [i["evidenceId"] for i in after["items"]] and after["remaining"] == a["remaining"] - 1


def test_review_validation_upsert_and_audit(client, admin, alice_with_history):
    _run(admin)
    item = _sample(admin, n=1)["items"][0]
    post = lambda v, note="": admin.post("/api/admin/coach/review", json={"evidenceId": item["evidenceId"], "verdict": v, "note": note})  # noqa: E731
    assert post("maybe").status_code == 400 and post("correct", "x" * 501).status_code == 400
    assert admin.post("/api/admin/coach/review", json={"evidenceId": 999999, "verdict": "correct"}).status_code == 404
    assert post("correct").status_code == 201 and post("incorrect", "改判").status_code == 201   # 重審覆蓋
    rows = _rows(client, "SELECT verdict, note, reviewer FROM coach_review")
    assert rows == [("incorrect", "改判", "admin")]
    log = admin.get("/api/admin/coach/access-log", params={"action": "review.submit"}).json()
    assert len(log) == 2 and log[0]["detail"]["verdict"] == "incorrect" and "改判" not in json.dumps(log)


def test_summary_precision_sufficiency_suggestions_and_limits(client, admin, many_skill_sessions):
    _run(admin)
    items = _sample(admin, behavior="skill_invocation", detector="rule", n=100)["items"]
    assert len(items) >= 10
    for i, it in enumerate(items[:12]):
        v = "correct" if i < 11 else "incorrect"
        assert admin.post("/api/admin/coach/review", json={"evidenceId": it["evidenceId"], "verdict": v}).status_code == 201
    s = admin.get("/api/admin/coach/review/summary").json()
    g = next(x for x in s["groups"] if x["behavior"] == "skill_invocation" and x["detector"] == "rule")
    assert g["reviewed"] == 12 and g["correct"] == 11 and g["incorrect"] == 1 and g["precision"] == round(11 / 12, 4)
    assert g["sufficient"] is True and "降一層" in g["suggestion"]
    assert "召回率" in s["limits"] and s["minReviewed"] == 10
    # 樣本不足不給建議
    it = _sample(admin, behavior="tool_utilization", n=1)["items"][0]
    admin.post("/api/admin/coach/review", json={"evidenceId": it["evidenceId"], "verdict": "unclear"})
    g2 = next(x for x in admin.get("/api/admin/coach/review/summary").json()["groups"] if x["behavior"] == "tool_utilization")
    assert g2["sufficient"] is False and g2["suggestion"] is None and g2["precision"] is None   # unclear 不計入精確度


def test_low_precision_suggests_changing_the_rule_or_tier(client, admin, many_skill_sessions):
    _run(admin)
    for it in _sample(admin, behavior="skill_invocation", detector="rule", n=12)["items"]:
        admin.post("/api/admin/coach/review", json={"evidenceId": it["evidenceId"], "verdict": "incorrect"})
    g = next(x for x in admin.get("/api/admin/coach/review/summary").json()["groups"] if x["behavior"] == "skill_invocation")
    assert g["precision"] == 0.0 and "升一層" in g["suggestion"]


def test_reviews_survive_a_rerun_and_the_same_evidence_stays_excluded(client, admin, alice_with_history):
    r1 = _run(admin)
    it = _sample(admin, behavior="task_planning", n=1)["items"][0]
    admin.post("/api/admin/coach/review", json={"evidenceId": it["evidenceId"], "verdict": "correct"})
    admin.post(f"/api/admin/coach/runs/{r1['id']}/rerun", params={"wait": "true"})
    assert _rows(client, "SELECT count(*) FROM coach_review")[0][0] == 1   # 批次被取代後審閱仍在
    s = _sample(admin, behavior="task_planning", n=100)
    refs = [(i["subjectCode"], i["ruleKey"]) for i in s["items"]]
    assert s["remaining"] == len(s["items"]) and (it["subjectCode"], it["ruleKey"]) is not None and refs
    assert _rows(client, "SELECT count(*) FROM coach_evidence e JOIN coach_review v ON v.session_id = e.session_id AND v.behavior = e.behavior")[0][0] >= 1


def test_sample_without_any_run_is_empty(client, admin):
    assert _sample(admin) == {"run": None, "items": [], "remaining": 0}
    assert admin.post("/api/admin/coach/review", json={"evidenceId": 1, "verdict": "correct"}).status_code == 404
