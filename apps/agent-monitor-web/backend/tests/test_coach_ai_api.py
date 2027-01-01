"""協作總覽 AI 分析 API：權限（管理端限管理員、使用者端本人／管理員）、存取稽核、設定驗證、手動觸發、回應不含姓名帳號。"""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from app.coach import ai_analysis, batch
from app.coach.llm.prompts import COLLAB_CARDS
from tests.conftest import new_session
from tests.test_coach_ai_analysis import FakeLLM, _prepare, scored  # noqa: F401  (fixtures)
from tests.test_coach_llm import _enable_llm, admin, people, planning_session  # noqa: F401  (fixtures)

BASE = "/api/admin/coach/ai-analysis"


@pytest.fixture(autouse=True)
def sync(monkeypatch):
    monkeypatch.setattr(ai_analysis, "BACKGROUND", False)


@pytest.fixture()
def fake(monkeypatch):
    f = FakeLLM()
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    return f


def _body(**over):
    return {"tier": "local", "withBatch": False, "independent": {"enabled": False, "hour": 4}, **over}


def test_admin_endpoints_require_admin(client, admin, people):
    anon = TestClient(client.app)
    user = new_session(client, "alice", "alice-pw")
    calls = [("get", BASE, None), ("put", BASE, _body()), ("post", BASE + "/runs", {"mode": "all"}), ("get", BASE + "/runs", None)]
    for method, url, body in calls:
        assert getattr(anon, method)(url, **({"json": body} if body else {})).status_code == 401
        assert getattr(user, method)(url, **({"json": body} if body else {})).status_code == 403
    assert admin.get(BASE).status_code == 200


def test_get_returns_settings_warnings_llm_state_and_runs(client, admin, people):
    r = admin.get(BASE).json()
    assert r["settings"] == {"tier": "local", "withBatch": False, "independent": {"enabled": False, "hour": 4}}
    assert r["batchSchedule"]["hour"] == 3 and r["warnings"] == [] and r["runs"] == [] and r["running"] is None
    assert r["llm"]["usable"] is False and "LLM 尚未啟用" in r["llm"]["message"]


def test_put_saves_settings_warns_but_does_not_reject_early_independent_time(client, admin, people):
    r = admin.put(BASE, json=_body(withBatch=True, independent={"enabled": True, "hour": 3}))
    assert r.status_code == 200
    v = r.json()
    assert v["settings"]["withBatch"] is True and v["settings"]["independent"] == {"enabled": True, "hour": 3}
    assert any("至少 1 小時" in w for w in v["warnings"])                  # 只提醒
    assert admin.put(BASE, json=_body(independent={"enabled": True, "hour": 24})).status_code == 422
    assert admin.put(BASE, json=_body(tier="bogus")).status_code == 400
    log = admin.get("/api/admin/coach/access-log", params={"action": "ai_analysis.settings"}).json()
    assert log and log[0]["detail"]["independent"] == {"enabled": True, "hour": 3}


def test_cloud_tier_is_saved_but_reported_unusable_until_allow_cloud(client, admin, people):
    tiers = {"local": {"base_url": "http://127.0.0.1:9", "model": "m"}, "cloud": {"base_url": "http://127.0.0.1:9", "model": "m"}}
    _enable_llm(admin, tiers=tiers)
    v = admin.put(BASE, json=_body(tier="cloud")).json()
    assert v["settings"]["tier"] == "cloud" and v["llm"]["usable"] is False and "allow_cloud" in v["llm"]["message"]
    r = admin.post(BASE + "/runs", json={"mode": "all"})
    assert r.status_code == 400 and "allow_cloud" in r.json()["detail"]
    admin.put("/api/admin/coach/llm", json={"enabled": True, "allowCloud": True, "tiers": tiers, "purposes": {"collab_analysis": "cloud"}})
    assert admin.get(BASE).json()["llm"]["usable"] is True


def test_manual_run_endpoints_and_errors(client, admin, people, planning_session, scored, fake):
    _prepare(admin)
    r = admin.post(BASE + "/runs", json={"mode": "selected", "userIds": [people["alice"]]})
    assert r.status_code == 202
    run = r.json()
    assert run["trigger"] == "manual_selected" and run["triggeredBy"] == "admin" and run["status"] == "succeeded"
    assert admin.post(BASE + "/runs", json={"mode": "all"}).status_code == 202
    assert admin.post(BASE + "/runs", json={"mode": "selected"}).status_code == 400
    assert admin.post(BASE + "/runs", json={"mode": "selected", "userIds": [999999]}).status_code == 404
    assert admin.post(BASE + "/runs", json={"mode": "nope"}).status_code == 400
    ai_analysis.create_run(client.app.state.pools, trigger="manual_all", triggered_by="x", scope={"all": True}, total=1)
    assert admin.post(BASE + "/runs", json={"mode": "all"}).status_code == 409
    runs = admin.get(BASE + "/runs").json()
    assert runs and runs[0]["status"] == "running"
    assert any(e["action"] == "ai_analysis.run" for e in admin.get("/api/admin/coach/access-log", params={"limit": 50}).json())


def test_user_endpoint_returns_own_latest_opinions_and_notice_without_identity(client, admin, people, planning_session, scored, fake):
    _prepare(admin)
    alice = new_session(client, "alice", "alice-pw")
    none = alice.get("/api/coach/me/ai-analysis").json()
    assert set(none["cards"]) == set(COLLAB_CARDS) and all(c["state"] == "none" and c["reason"] for c in none["cards"].values())
    admin.post(BASE + "/runs", json={"mode": "selected", "userIds": [people["alice"]]})
    r = alice.get("/api/coach/me/ai-analysis")
    assert r.status_code == 200
    d = r.json()
    assert d["subjectCode"].startswith("U-") and "考核" in d["notice"]
    assert all(c["state"] == "ok" and 3 <= len(c["points"]) <= 5 and c["runId"] and c["reportRunId"] and c["createdAt"] for c in d["cards"].values())
    assert "alice" not in json.dumps(d).lower()                              # 回應不含姓名／帳號
    assert no_store(r)


def no_store(r):
    return r.headers.get("cache-control") == "no-store"


def test_permissions_and_access_audit_for_other_users_results(client, admin, people, planning_session, scored, fake):
    _prepare(admin)
    admin.post(BASE + "/runs", json={"mode": "selected", "userIds": [people["alice"]]})
    ca, cb = new_session(client, "alice", "alice-pw"), new_session(client, "bob", "bob-pw")
    assert cb.get(f"/api/coach/subjects/{people['alice']}/ai-analysis").status_code == 403       # 他人不可看
    assert ca.get(f"/api/coach/subjects/{people['alice']}/ai-analysis").status_code == 200        # 本人
    assert admin.get(f"/api/coach/subjects/{people['alice']}/ai-analysis").status_code == 200     # 管理員看他人
    assert admin.get("/api/coach/subjects/99999/ai-analysis").status_code == 404
    assert TestClient(client.app).get("/api/coach/me/ai-analysis").status_code == 401
    log = admin.get("/api/admin/coach/access-log", params={"action": "subject.ai_analysis", "limit": 50}).json()
    assert any(e["actor"] == "admin" and e["allowed"] for e in log)                                # 管理員查看他人：有存取紀錄
    assert any(not e["allowed"] for e in log)                                                      # 被拒絕的嘗試也記錄


def test_running_state_is_visible_to_the_user_while_a_run_is_in_progress(client, admin, people, planning_session, fake):
    _enable_llm(admin)
    ai_analysis.create_run(client.app.state.pools, trigger="manual_all", triggered_by="x", scope={"all": True}, total=1)
    d = new_session(client, "alice", "alice-pw").get("/api/coach/me/ai-analysis").json()
    assert d["running"] is True and all(c["state"] == "running" for c in d["cards"].values())


def test_failures_endpoint_lists_run_error_and_per_user_reasons_for_admin_only(client, admin, people, planning_session, scored, monkeypatch):
    f = FakeLLM(script=["壞", "壞"])
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    _prepare(admin)
    run = admin.post(BASE + "/runs", json={"mode": "selected", "userIds": [people["alice"]]}).json()
    assert run["status"] == "failed"
    r = admin.get(f"{BASE}/runs/{run['id']}/failures")
    assert r.status_code == 200
    d = r.json()
    assert d["run"]["id"] == run["id"] and len(d["failures"]) == 1                      # 六張卡片原因相同，每人一筆
    assert d["failures"][0]["userId"] == people["alice"] and d["failures"][0]["account"] == "alice"
    assert d["failures"][0]["reason"].startswith(ai_analysis.REASON_LLM_FAILED)
    assert admin.get(f"{BASE}/runs/999999/failures").status_code == 404
    assert new_session(client, "alice", "alice-pw").get(f"{BASE}/runs/{run['id']}/failures").status_code == 403
    assert TestClient(client.app).get(f"{BASE}/runs/{run['id']}/failures").status_code == 401


def test_failures_endpoint_for_a_run_that_only_has_a_run_level_error(client, admin, people):
    pools = client.app.state.pools
    ai_analysis.set_settings(pools, True, False, 4, "t")
    ai_analysis.after_scheduled_batch(pools, client.app.state.settings, {"trigger": "schedule", "status": "succeeded"})   # LLM 未啟用 → 失敗紀錄
    rid = admin.get(BASE + "/runs").json()[0]["id"]
    d = admin.get(f"{BASE}/runs/{rid}/failures").json()
    assert d["run"]["status"] == "failed" and "不可用" in d["run"]["error"] and d["failures"] == []
