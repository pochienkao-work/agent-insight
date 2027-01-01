"""改善建議、個人改善計畫、建議回饋（FR-301～304）；含 spec §2「高質量建議報告」六點的程式化檢核。"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone

import psycopg
import pytest
from fastapi.testclient import TestClient

from app import security
from app.coach import recommend, scoring
from app.coach.recommend import CostRow
from tests.conftest import add_machine, insert_user, login, new_session
from tests.test_coach_scoring import ALL_B, AS_OF, ev, score_of, task

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD


# ---------------------------------------------------------------- 純函式：觸發與內容

class NoLLM:
    """不可用的 LLM 閘道替身（所有建議都使用範本）。"""
    stats: dict = {}

    def available(self, purpose):
        return False


def build(tasks, evals, present, *, params=None, skills=None, costs=None, strategy=None, uid=1):
    e = ev(tasks, evals, present)
    sc = scoring.compute(tasks, e, params, AS_OF)
    profiles = {uid: {"strategy": strategy}} if strategy else {}
    return recommend.compute(tasks, sc, profiles, skills or {}, costs or {}, params, NoLLM())[uid], sc


def ten(n=10, **kw):
    return [task(f"s{i}", **kw) for i in range(n)]


def by_area(ur):
    return {r.area: r for r in ur.recs}


def test_planning_recommendation_is_triggered_only_when_rate_is_clearly_below_target():
    ts = ten()
    low, _ = build(ts, [("task_planning", "llm", None)], [("task_planning", {"s0"})])         # 0.1 / 0.5 = 0.2 → 高優先
    r = by_area(low)["task_planning"]
    assert r.priority == "high" and r.phase == 1 and r.basis == "llm"
    assert "10 個適用任務" in r.observation and "1 個（10%）" in r.observation and "50%" in r.observation   # 觀察事實含數字
    ok, _ = build(ts, [("task_planning", "llm", None)], [("task_planning", {f"s{i}" for i in range(4)})])   # 0.4 / 0.5 = 0.8 → 不建議
    assert "task_planning" not in by_area(ok) and all(n["area"] != "task_planning" for n in ok.not_evaluated)   # 評估過了、沒有問題 ≠ 未評估
    mid, _ = build(ts, [("task_planning", "llm", None)], [("task_planning", {f"s{i}" for i in range(2)})])  # 0.2 / 0.5 = 0.4 → 中
    assert by_area(mid)["task_planning"].priority == "medium"


def test_boundary_at_the_low_ratio():
    ts = ten()
    just_under, _ = build(ts, [("task_planning", "llm", None)], [("task_planning", {f"s{i}" for i in range(2)})], params={"targets": {"task_planning": 0.34}})  # 0.2/0.34=0.588
    assert "task_planning" in by_area(just_under)
    at, _ = build(ts, [("task_planning", "llm", None)], [("task_planning", {f"s{i}" for i in range(3)})], params={"targets": {"task_planning": 0.5}})   # 0.3/0.5 = 0.6 → 不觸發
    assert "task_planning" not in by_area(at)


def test_no_evidence_no_recommendation_and_the_reason_is_disclosed():
    ts = ten()
    ur, _ = build(ts, [("task_planning", "fallback", None), ("result_verification", "fallback", None), ("decomposition", "fallback", None)], [])
    assert ur.recs == []
    ne = {n["area"]: n for n in ur.not_evaluated}
    assert {"task_planning", "decomposition", "verification"} <= set(ne)
    assert all("LLM" in ne[a]["reason"] for a in ("task_planning", "decomposition", "verification"))
    assert "cost_efficiency" in ne and "沒有 token" in ne["cost_efficiency"]["reason"]


def test_too_few_tasks_means_no_conclusions_for_any_area():
    ts = ten(3)
    ur, _ = build(ts, [(b, "llm", None) for b in ALL_B], [])
    assert ur.recs == [] and {n["area"] for n in ur.not_evaluated} == set(recommend.AREAS)
    assert all("低於最少 5" in n["reason"] and "不下結論" in n["reason"] for n in ur.not_evaluated)


def test_verification_confidence_is_capped_and_reminds_it_cannot_confirm_pass():
    ts = ten()
    ur, _ = build(ts, [("result_verification", "llm", None)], [])
    r = by_area(ur)["verification"]
    assert r.confidence <= 0.6 and "無法確認測試是否真的通過" in r.action and "無法確認測試是否通過" in r.judgement + r.action or "無法確認測試是否真的通過" in r.action


def test_confidence_formula_grows_with_sample_and_respects_caps():
    assert recommend._confidence("llm", 0, "task_planning") == 0.5
    assert recommend._confidence("llm", 20, "task_planning") == 0.8
    assert recommend._confidence("llm", 100, "task_planning") == 0.8      # LLM 基礎上限 0.8
    assert recommend._confidence("fact", 100, "agent_selection") == 0.8   # 0.5 + 0.3
    assert recommend._confidence("llm", 100, "verification") == 0.6


def test_evidence_references_example_sessions_that_lack_the_behavior():
    ts = ten()
    for i, t in enumerate(ts):
        t.started_at = t.started_at + timedelta(minutes=i)
    ur, _ = build(ts, [("task_planning", "llm", None)], [("task_planning", {"s0", "s1"})])
    r = by_area(ur)["task_planning"]
    rate_ev = next(e for e in r.evidence if e["type"] == "rate")
    without = next(e for e in r.evidence if e["type"] == "sessions_without")
    assert rate_ev["explorer"] == {"behavior": "task_planning"} and rate_ev["presentTasks"] == 2 and rate_ev["eligibleTasks"] == 10
    assert len(without["sessions"]) == 5 and not ({"s0", "s1"} & set(without["sessions"])) and without["sessions"][0] == "s9"   # 最近的在前


def test_skill_mismatch_is_a_fact_based_recommendation():
    ts = ten()
    skills = {(1, "claude-code", "qa-reviewer"): (0, 0, 4), (1, "claude-code", "used-skill"): (3, 0, 9), (1, "codex", "rare"): (0, 0, 2), (1, "codex", "attrib"): (0, 5, 5)}
    ur, _ = build(ts, [("skill_invocation", "fact", None)], [("skill_invocation", {f"s{i}" for i in range(6)})], skills=skills)
    r = by_area(ur)["skill_utilization"]
    assert r.basis == "fact" and r.priority == "low" and "「qa-reviewer」" in r.observation and "4 次" in r.observation
    assert "used-skill" not in r.observation and "rare" not in r.observation and "attrib" not in r.observation   # 有呼叫／提及不足 3 次／有歸屬者不算
    assert r.evidence == [{"type": "skill_stat", "skill": "qa-reviewer", "source": "claude-code", "called": 0, "mentioned": 4}]
    none, _ = build(ts, [("skill_invocation", "fact", None)], [("skill_invocation", {f"s{i}" for i in range(6)})], skills={(1, "x", "a"): (0, 0, 2)})
    assert "skill_utilization" not in by_area(none)


def test_agent_selection_needs_at_least_two_repeated_delegations():
    ts = ten()
    st = lambda n: {"repeatedDelegation": {"pairs": n, "examples": [{"sessions": ["a", "b"], "sources": ["claude-code", "codex"]}], "definition": "d"}}  # noqa: E731
    assert "agent_selection" not in by_area(build(ts, [], [], strategy=st(1))[0])
    r = by_area(build(ts, [], [], strategy=st(3))[0])["agent_selection"]
    assert r.basis == "fact" and "3 組" in r.observation and r.evidence[0]["type"] == "repeated_delegation" and r.evidence[0]["total"] == 3


def _cost_tasks():
    ts = [task(f"c{i}", turns=2, tools=1, user=1) for i in range(5)]
    costs = {f"c{i}": CostRow(f"c{i}", 1.0, "big", 75.0) for i in range(4)}
    costs["c4"] = CostRow("c4", 0.1, "small", 1.5)
    return ts, costs


def test_cost_recommendation_estimates_savings_with_stated_assumptions():
    ts, costs = _cost_tasks()
    ur, _ = build(ts + [task(f"x{i}") for i in range(3)], [], [], costs=costs)
    r = by_area(ur)["cost_efficiency"]
    est = r.estimate
    assert est["candidateTasks"] == 4 and est["currentCost"] == 4.0 and est["currency"] == "USD"
    assert est["estimatedSavings"] == round(4 * (1 - 1 / 50), 4)             # 每個任務 1 USD × (1 − 1/50)
    assert any("假設" in a for a in est["assumptions"]) and any("估算" in a for a in est["assumptions"])
    assert "4 個簡單任務" in r.observation and "4.00 USD" in r.observation and r.basis == "fact"


@pytest.mark.parametrize("mutate", ["few", "cheap_total", "no_gap", "complex"])
def test_cost_recommendation_not_made_when_conditions_are_not_met(mutate):
    ts, costs = _cost_tasks()
    if mutate == "few":
        del costs["c0"], costs["c1"]; ts = [t for t in ts if t.session_id not in ("c0", "c1")]       # 候選 < 3
    elif mutate == "cheap_total":
        costs = {k: CostRow(v.session_id, 0.05, v.model, v.out_price) for k, v in costs.items()}       # 總額 < 0.5 USD
    elif mutate == "no_gap":
        costs = {k: CostRow(v.session_id, v.cost, "m", 10.0) for k, v in costs.items()}                # 沒有高低階差距
    elif mutate == "complex":
        ts = [task(t.session_id, turns=8, tools=30) for t in ts]                                       # 不是簡單任務
    ur, _ = build(ts + [task(f"x{i}") for i in range(3)], [], [], costs=costs)
    assert "cost_efficiency" not in by_area(ur)


def test_cost_comparison_is_within_the_same_source_only():
    a = [task(f"a{i}", source="claude-code", turns=2, tools=1) for i in range(4)]
    b = [task(f"b{i}", source="codex", turns=2, tools=1) for i in range(4)]
    costs = {t.session_id: CostRow(t.session_id, 1.0, "m", 75.0) for t in a} | {t.session_id: CostRow(t.session_id, 0.1, "m2", 1.5) for t in b}
    ur, _ = build(a + b + [task(f"x{i}") for i in range(3)], [], [], costs=costs)
    # claude-code 全部都是 75（來源內最低就是 75）→ 沒有差距；不會拿 codex 的便宜模型來比
    assert "cost_efficiency" not in by_area(ur)


def test_plan_items_are_ordered_by_phase_then_weakness():
    ts = ten()
    ur, _ = build(ts, [("task_planning", "llm", None), ("decomposition", "llm", None), ("result_verification", "llm", None)],
                  [("decomposition", {"s0"}), ("task_planning", {"s0", "s1"}), ("result_verification", {"s0", "s1"})],
                  strategy={"repeatedDelegation": {"pairs": 4, "examples": [], "definition": "d"}})
    items = recommend.plan_items(ur.recs)
    phases = [i["phase"] for i in items]
    assert phases == sorted(phases) and set(phases) == {1, 2, 3}
    p1 = [i for i in items if i["phase"] == 1]
    assert [i["area"] for i in p1] == ["decomposition", "task_planning"] or p1[0]["priority"] != "low"   # 階段內最弱的在前（decomposition 0.1/0.4 較弱）
    assert p1[0]["area"] == "decomposition"


# ---------------------------------------------------------------- 六點品質檢核（spec §2）

def quality_check(r: recommend.Rec) -> list[str]:
    """回傳違反的項目（空＝全部通過）。第 6 點（人工審閱『合理且可行』）由使用者回饋與管理員抽樣審閱，無法程式化。"""
    bad = []
    if not r.evidence or not (0 <= r.confidence <= 1):                                   # ① 證據連結與信心值
        bad.append("1-evidence-confidence")
    if not (r.observation and r.judgement and r.action) or len({r.observation, r.judgement, r.action}) < 3:   # ② 三層區分
        bad.append("2-three-layers")
    if not r.observation.startswith(("在 ", "有 ", "Skill", "觀察到")):                    # ③ 觀察事實以數字／事實陳述（不是結論）
        bad.append("3-fact-observation")
    steps = re.findall(r"^\d+\.", r.action, re.M)                                         # ④ 可執行：至少 2 個編號步驟
    if len(steps) < 2:
        bad.append("4-actionable")
    if any(b in r.observation + r.judgement + r.action for b in recommend.BANNED):       # ⑤ 不評價個人能力／績效
        bad.append("5-no-judgement-of-person")
    if r.area == "cost_efficiency" and not (r.estimate and r.estimate["assumptions"]):    # ⑤ 估算須標示前提
        bad.append("5-estimate-assumptions")
    return bad


def test_every_template_meets_the_automated_quality_points():
    ts = ten()
    ts2, costs = _cost_tasks()
    ur, _ = build(ts + ts2, [("task_planning", "llm", None), ("decomposition", "llm", None), ("result_verification", "llm", None), ("skill_invocation", "fact", None)],
                  [("skill_invocation", {"s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9"})],
                  skills={(1, "claude-code", "qa"): (0, 0, 5)}, costs=costs, strategy={"repeatedDelegation": {"pairs": 3, "examples": [], "definition": "d"}})
    assert {r.area for r in ur.recs} == {"task_planning", "decomposition", "verification", "agent_selection", "cost_efficiency", "skill_utilization"}
    for r in ur.recs:
        assert quality_check(r) == [], (r.area, quality_check(r))
    assert scoring.DISCLAIMER == recommend.DISCLAIMER_TEXT and "不得單獨作為考核" in recommend.DISCLAIMER_TEXT


def test_all_area_templates_are_concrete_and_neutral():
    for area, text in recommend._ACTION.items():
        assert len(re.findall(r"^\d+\.", text, re.M)) >= 2, area
        assert not any(b in text for b in recommend.BANNED), area
    for area, text in recommend._JUDGE.items():
        assert not any(b in text for b in recommend.BANNED), area
    assert "無法確認測試是否真的通過" in recommend._ACTION["verification"]


# ---------------------------------------------------------------- LLM 改寫驗證

def test_rewrite_validation_blocks_invented_numbers_person_judgement_and_empty_text():
    v = recommend.validate_rewrite("在 10 個適用任務中，其中 1 個（10%）觀察到跡象；參考比率為 50%。")
    ok = v({"judgement": "規劃跡象不多，可以先確認範圍。", "action": "1. 先列計畫\n2. 再執行，最多 5 步"})
    assert ok["action"].startswith("1.")
    assert v({"judgement": "只有 10% 與 50% 的數字", "action": "1. a\n2. b"})                      # 觀察事實中已有的數字可以引用
    for bad in ({"judgement": "你的能力不足，應該改進", "action": "1. a\n2. b"}, {"judgement": "還行", "action": "1. 照 87% 的標準做\n2. b"},
                {"judgement": "", "action": "1. a"}, {"judgement": "x", "action": "y" * 701}, {"judgement": "可降低績效風險", "action": "1. a\n2. b"}):
        with pytest.raises(ValueError):
            v(bad)


# ---------------------------------------------------------------- 資料庫整合

@pytest.fixture()
def admin(client):
    c = TestClient(client.app)
    assert login(c, "admin", ADMIN_PW).status_code == 200
    return c


def _enable_llm(admin):
    r = admin.put("/api/admin/coach/llm", json={"enabled": True, "allowCloud": True,
                                                "tiers": {"local": {"base_url": "http://127.0.0.1:9", "model": "stub-model"}, "cloud": {"base_url": "https://x.example/v1", "model": "big-stub"}}})
    assert r.status_code == 200, r.text


@pytest.fixture()
def alice_no_planning(client, rich_session):
    """alice：8 個實質任務（4 輪、10 次工具呼叫），沒有任何規劃用語 → LLM 可用時規劃比率為 0。"""
    uid = insert_user(client, "alice", "alice-pw")
    add_machine(client, uid, "HOST-A", "alice")
    sids = [rich_session("HOST-A", "alice",
                         [("user", f"請修改第 {i} 個頁面"), ("assistant", "ok", {"model": "m1"}), ("user", "繼續"), ("assistant", "好", {"model": "m1"}),
                          ("user", "再改"), ("assistant", "ok", {"model": "m1"}), ("user", "好了")],
                         tools=[(2, "Bash", None, None)] * 10) for i in range(8)]
    return uid, sids


def _run(admin):
    now = datetime.now(timezone.utc)
    r = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json={"periodFrom": (now - timedelta(days=7)).isoformat(), "periodTo": (now + timedelta(days=1)).isoformat()})
    assert r.status_code == 202 and r.json()["status"] == "succeeded", r.text
    return r.json()


def _rows(client, sql, params=()):
    with client.app.state.pools.write.connection() as conn:
        return conn.execute(sql, params).fetchall()


@pytest.fixture()
def llm_run(client, admin, alice_no_planning, monkeypatch):
    from app.coach import batch
    from tests.test_coach_llm import Stub

    _enable_llm(admin)
    stub = Stub(confirm=True)
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda t, c: stub)
    run = _run(admin)
    return run, stub


def test_without_llm_nothing_is_recommended_and_the_reasons_are_shown(client, admin, alice_no_planning):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    body = ca.get("/api/coach/me/recommendations").json()
    ne = {n["area"]: n for n in body["notEvaluated"]}
    assert not any(r["area"] in ("task_planning", "decomposition", "verification") for r in body["recommendations"])
    assert {"task_planning", "decomposition", "verification"} <= set(ne) and all("LLM" in ne[a]["reason"] for a in ("task_planning", "decomposition", "verification"))
    assert "不得單獨作為考核" in body["disclaimer"] and body["areas"]["task_planning"] == "任務規劃"


def test_recommendations_with_llm_have_three_layers_evidence_and_confidence(client, admin, llm_run, alice_no_planning):
    run, stub = llm_run
    uid, sids = alice_no_planning
    ca = new_session(client, "alice", "alice-pw")
    body = ca.get("/api/coach/me/recommendations").json()
    recs = {r["area"]: r for r in body["recommendations"]}
    assert {"task_planning", "decomposition", "verification"} <= set(recs)
    r = recs["task_planning"]
    assert r["priority"] == "high" and r["phase"] == 1 and r["phaseLabel"] == "任務規劃" and r["basis"] == "llm"
    assert r["observation"].startswith("在 ") and r["judgement"] and r["action"] and r["evidence"][0]["type"] == "rate"
    assert 0 < r["confidence"] <= 0.8 and recs["verification"]["confidence"] <= 0.6
    assert r["generatedBy"] == "llm" and r["judgement"].startswith("（LLM）")        # 建議文字由 LLM 改寫
    assert r["observation"] != r["judgement"] and "（LLM）" not in r["observation"]   # 觀察事實永遠由程式產生
    sess = next(e for e in r["evidence"] if e["type"] == "sessions_without")["sessions"]
    assert sess and set(sess) <= set(sids) | {"S-ALICE-1"}
    # 排序：優先度高的在前
    pri = [x["priority"] for x in body["recommendations"]]
    assert pri == sorted(pri, key=["high", "medium", "low"].index)
    # LLM 看到的只有結構化摘要，沒有對話內容
    sent = [p for k, p in stub.calls if k == "recommend"]
    assert sent and all(set(p) == {"area", "observation", "facts", "templateJudgement", "templateAction"} for p in sent)
    assert "請修改第" not in json.dumps(sent, ensure_ascii=False)


def test_llm_rewrite_failure_falls_back_to_the_template(client, admin, alice_no_planning, monkeypatch):
    from app.coach import batch
    from tests.test_coach_llm import Stub

    _enable_llm(admin)
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda t, c: Stub(rewrite={"judgement": "你的能力不足", "action": "1. a\n2. b"}))   # 不合格的改寫
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    r = next(x for x in ca.get("/api/coach/me/recommendations").json()["recommendations"] if x["area"] == "task_planning")
    assert r["generatedBy"] == "template" and r["action"] == recommend._ACTION["task_planning"]
    assert _rows(client, "SELECT count(*) FROM coach_llm_call WHERE purpose = 'recommendation' AND status = 'invalid'")[0][0] >= 1


def test_recommendation_permissions_and_audit(client, admin, llm_run, alice_no_planning):
    uid, _ = alice_no_planning
    bob = insert_user(client, "bob", "bob-pw")
    add_machine(client, bob, "HOST-A", "bob")
    ca, cb = new_session(client, "alice", "alice-pw"), new_session(client, "bob", "bob-pw")
    assert ca.get(f"/api/coach/subjects/{uid}/recommendations").status_code == 200
    assert cb.get(f"/api/coach/subjects/{uid}/recommendations").status_code == 403
    assert cb.get(f"/api/coach/subjects/{uid}/plan").status_code == 403
    assert admin.get(f"/api/coach/subjects/{uid}/recommendations").status_code == 200
    assert admin.get("/api/coach/subjects/99999/plan").status_code == 404
    assert TestClient(client.app).get("/api/coach/me/recommendations").status_code == 401
    assert cb.get("/api/coach/me/recommendations").json()["recommendations"] == []   # bob 看不到 alice 的建議
    assert {e["action"] for e in admin.get("/api/admin/coach/access-log", params={"limit": 200}).json()} >= {"subject.recommendations", "subject.plan"}


def test_plan_is_created_by_the_run_ordered_by_phase_and_user_can_mark_progress(client, admin, llm_run):
    ca = new_session(client, "alice", "alice-pw")
    plan = ca.get("/api/coach/me/plan").json()
    assert [p["phase"] for p in plan["phases"]] == [1, 2, 3] and [p["label"] for p in plan["phases"]] == ["任務規劃", "執行品質", "Agent 協作"]
    areas = {i["area"]: i for p in plan["phases"] for i in p["items"]}
    assert {"task_planning", "decomposition", "verification"} <= set(areas) and all(i["status"] == "todo" and i["active"] for i in areas.values())
    assert plan["focusPhase"] == 1 and plan["progress"]["done"] == 0 and plan["progress"]["total"] >= 3
    done = ca.put("/api/coach/me/plan/items/task_planning", json={"status": "done"}).json()
    item = next(i for p in done["phases"] for i in p["items"] if i["area"] == "task_planning")
    assert item["status"] == "done" and item["completedAt"] and done["progress"]["done"] == 1
    back = ca.put("/api/coach/me/plan/items/task_planning", json={"status": "doing"}).json()
    assert next(i for p in back["phases"] for i in p["items"] if i["area"] == "task_planning")["completedAt"] is None
    assert ca.put("/api/coach/me/plan/items/task_planning", json={"status": "bogus"}).status_code == 400
    assert ca.put("/api/coach/me/plan/items/no_such_area", json={"status": "done"}).status_code == 404
    rec = ca.get("/api/coach/me/recommendations").json()["recommendations"]
    assert next(r for r in rec if r["area"] == "task_planning")["planStatus"] == "doing"


def test_only_the_owner_can_change_plan_and_feedback(client, admin, llm_run):
    # 管理員沒有 alice 的計畫項目 → 對自己的 plan 操作找不到；也沒有能代為標記他人的入口
    assert admin.put("/api/coach/me/plan/items/task_planning", json={"status": "done"}).status_code == 404
    assert admin.put("/api/coach/me/feedback/task_planning", json={"rating": "adopted"}).status_code == 404
    assert admin.put("/api/coach/subjects/2/plan/items/task_planning", json={"status": "done"}).status_code in (404, 405)
    assert TestClient(client.app).put("/api/coach/me/plan/items/task_planning", json={"status": "done"}).status_code == 401


def test_rerun_keeps_user_progress_updates_text_and_deactivates_resolved_items(client, admin, llm_run, alice_no_planning, rich_session):
    run, _ = llm_run
    ca = new_session(client, "alice", "alice-pw")
    ca.put("/api/coach/me/plan/items/task_planning", json={"status": "done"})
    ca.put("/api/coach/me/plan/items/decomposition", json={"status": "doing"})
    # 再跑一次：同樣的資料 → 項目與狀態都保留
    admin.post(f"/api/admin/coach/runs/{run['id']}/rerun", params={"wait": "true"})
    items = {i["area"]: i for p in ca.get("/api/coach/me/plan").json()["phases"] for i in p["items"]}
    assert items["task_planning"]["status"] == "done" and items["decomposition"]["status"] == "doing" and items["verification"]["status"] == "todo"
    # 讓規劃變好（新增多個有規劃用語的任務）→ 該建議不再觸發 → 項目停用，但已完成的狀態保留
    uid, _ = alice_no_planning
    for i in range(12):
        rich_session("HOST-A", "alice", [("user", f"請先規劃再改第 {i} 頁，步驟要列清楚"), ("assistant", "以下是實作計畫：1.", {"model": "m1"}), ("user", "繼續"), ("assistant", "ok", {"model": "m1"}),
                                         ("user", "再改"), ("assistant", "ok", {"model": "m1"}), ("user", "好")], tools=[(2, "Bash", None, None)] * 10)
    admin.post(f"/api/admin/coach/runs/{run['id']}/rerun", params={"wait": "true"})
    rec_areas = {r["area"] for r in ca.get("/api/coach/me/recommendations").json()["recommendations"]}
    plan = ca.get("/api/coach/me/plan").json()
    items = {i["area"]: i for p in plan["phases"] for i in p["items"]}
    if "task_planning" not in rec_areas:
        assert items["task_planning"]["active"] is False and items["task_planning"]["status"] == "done"
    assert plan["progress"]["done"] >= 1


def test_feedback_validation_upsert_and_visibility(client, admin, llm_run):
    ca = new_session(client, "alice", "alice-pw")
    put = lambda area, **b: ca.put(f"/api/coach/me/feedback/{area}", json=b)  # noqa: E731
    assert put("task_planning", rating="adopted", note="有用").status_code == 200
    assert put("task_planning", rating="inaccurate", note="其實有規劃").status_code == 200       # 可改
    assert put("task_planning", rating="great").status_code == 400
    assert put("task_planning", rating="adopted", note="x" * 501).status_code == 422
    assert put("nope", rating="adopted").status_code == 400
    assert put("cost_efficiency", rating="adopted").status_code == 404                              # 目前沒有這項建議
    assert _rows(client, "SELECT rating, note FROM coach_feedback") == [("inaccurate", "其實有規劃")]
    rec = next(r for r in ca.get("/api/coach/me/recommendations").json()["recommendations"] if r["area"] == "task_planning")
    assert rec["feedback"] == {"rating": "inaccurate", "note": "其實有規劃"}


def test_feedback_summary_is_aggregate_only_and_does_not_change_scores(client, admin, llm_run):
    ca = new_session(client, "alice", "alice-pw")
    before = ca.get("/api/coach/me/scores").json()
    ca.put("/api/coach/me/feedback/task_planning", json={"rating": "adopted", "note": "私人備註 XYZ"})
    ca.put("/api/coach/me/feedback/verification", json={"rating": "useless"})
    s = admin.get("/api/admin/coach/feedback-summary").json()
    by = {a["area"]: a for a in s["areas"]}
    assert by["task_planning"]["adopted"] == 1 and by["task_planning"]["adoptionRate"] == 1.0 and by["verification"]["useless"] == 1 and by["verification"]["adoptionRate"] == 0.0
    assert by["decomposition"]["total"] == 0 and by["decomposition"]["adoptionRate"] is None
    assert "XYZ" not in json.dumps(s) and "alice" not in json.dumps(s) and "U-" not in json.dumps(s)
    assert ca.get("/api/coach/me/scores").json()["scores"] == before["scores"]                       # 回饋不影響分數
    assert new_session(client, "alice", "alice-pw").get("/api/admin/coach/feedback-summary").status_code == 403
    assert admin.get("/api/admin/coach/access-log", params={"action": "self.feedback"}).json()


def test_cost_recommendation_from_real_usage_and_prices(client, admin, rich_session):
    uid = insert_user(client, "alice", "alice-pw")
    add_machine(client, uid, "HOST-A", "alice")
    with psycopg.connect(client.settings.conninfo()) as conn:
        for model, out in (("cheap-model", 1.5), ("big-model", 75)):
            conn.execute("INSERT INTO public.model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from) "
                         "VALUES (%s, %s, %s, 0, 0, '2020-01-01')", (model, out / 5, out))
        conn.commit()
    sids = []
    try:
        for i in range(5):
            model = "cheap-model" if i == 4 else "big-model"
            sids.append(rich_session("HOST-A", "alice", [("user", f"問個小問題 {i}"), ("assistant", "答", {"model": model})]))
        with psycopg.connect(client.settings.conninfo()) as conn:
            for sid in sids:
                conn.execute("INSERT INTO public.usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens) "
                             "SELECT m.id, 0, 20000, 0, 0 FROM public.message m WHERE m.session_id = %s AND m.role = 'assistant'", (sid,))
            conn.commit()
        for i in range(3):   # 補足任務數（最少 5 個）
            sids.append(rich_session("HOST-A", "alice", [("user", f"另一個任務 {i}"), ("assistant", "ok", {"model": "cheap-model"})]))
        _run(admin)
        ca = new_session(client, "alice", "alice-pw")
        body = ca.get("/api/coach/me/recommendations").json()
        r = next(x for x in body["recommendations"] if x["area"] == "cost_efficiency")
        est = r["estimate"]
        # 4 個 big-model 任務（各 20000 輸出 token × 75 USD/百萬 = 1.5 USD）＋ seed 的 alice 任務（test-model，約 0.0315 USD，單價為最低的 10 倍）
        assert r["basis"] == "fact" and est["candidateTasks"] == 5 and est["currency"] == "USD"
        assert est["currentCost"] == pytest.approx(4 * 1.5 + 0.0315, abs=1e-3)
        assert est["estimatedSavings"] == pytest.approx(4 * 1.5 * (1 - 1 / 50) + 0.0315 * (1 - 1 / 10), abs=1e-3)
        assert r["evidence"][0]["type"] == "cost" and len(r["evidence"][0]["sessions"]) == 5 and r["phase"] == 3
    finally:
        with psycopg.connect(client.settings.conninfo()) as conn:
            conn.execute("DELETE FROM public.usage WHERE message_id IN (SELECT id FROM public.message WHERE session_id = ANY(%s))", (sids,))
            conn.execute("DELETE FROM public.model_price WHERE model IN ('cheap-model', 'big-model')")
            conn.commit()


def test_db_constraints_reject_evidence_less_recommendations_and_inconsistent_plan_items(client, admin, llm_run):
    run, _ = llm_run
    with pytest.raises(psycopg.errors.CheckViolation):
        with client.app.state.pools.write.connection() as conn:
            conn.execute("INSERT INTO coach_recommendation (run_id, user_id, area, phase, priority, observation, judgement, action, evidence, confidence, basis, generated_by, formula_version) "
                         "VALUES (%s, 2, 'task_planning', 1, 'low', 'o', 'j', 'a', '[]'::jsonb, 0.5, 'fact', 'template', 'r1')", (run["id"],))
    with pytest.raises(psycopg.errors.CheckViolation):
        with client.app.state.pools.write.connection() as conn:
            conn.execute("UPDATE coach_plan_item SET status = 'done' WHERE id = (SELECT min(id) FROM coach_plan_item)")   # done 必須有完成時間
    with pytest.raises(psycopg.errors.CheckViolation):
        with client.app.state.pools.write.connection() as conn:
            conn.execute("INSERT INTO coach_feedback (user_id, area, rating) VALUES (2, 'task_planning', 'meh')")


def test_rerun_supersedes_recommendations_but_not_plan_or_feedback(client, admin, llm_run):
    run, _ = llm_run
    ca = new_session(client, "alice", "alice-pw")
    ca.put("/api/coach/me/feedback/task_planning", json={"rating": "adopted"})
    n = _rows(client, "SELECT count(*) FROM coach_recommendation WHERE run_id = %s", (run["id"],))[0][0]
    assert n > 0
    r2 = admin.post(f"/api/admin/coach/runs/{run['id']}/rerun", params={"wait": "true"}).json()
    assert _rows(client, "SELECT count(*) FROM coach_recommendation WHERE run_id = %s", (run["id"],))[0][0] == 0
    assert _rows(client, "SELECT count(*) FROM coach_recommendation WHERE run_id = %s", (r2["id"],))[0][0] == n
    assert _rows(client, "SELECT count(*) FROM coach_feedback")[0][0] == 1 and _rows(client, "SELECT count(*) FROM coach_plan_item")[0][0] >= 3


def test_users_without_tasks_get_empty_recommendations_and_plan(client, admin, llm_run):
    insert_user(client, "dave", "dave-pw")
    cd = new_session(client, "dave", "dave-pw")
    assert cd.get("/api/coach/me/recommendations").json()["recommendations"] == []
    p = cd.get("/api/coach/me/plan").json()
    assert p["focusPhase"] is None and p["progress"] == {"done": 0, "total": 0}
