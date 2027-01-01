"""Evidence Explorer（FR-105）：篩選、分頁、跳到原始訊息、授權與稽核。"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import security
from tests.conftest import add_machine, insert_user, login, new_session

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD
PLAN_TEXT = "請先規劃一下，我的目標是把報表速度提升，限制是不能改資料庫。完成後請跑測試"


@pytest.fixture()
def admin(client):
    c = TestClient(client.app)
    assert login(c, "admin", ADMIN_PW).status_code == 200
    return c


@pytest.fixture()
def people(client):
    ids = {}
    for name, host in (("alice", "HOST-A"), ("bob", "HOST-A"), ("carol", "HOST-B")):
        ids[name] = insert_user(client, name, f"{name}-pw")
        add_machine(client, ids[name], host, name)
    return ids


@pytest.fixture()
def alice_sessions(rich_session, people):
    s1 = rich_session(
        "HOST-A", "alice",
        [("user", PLAN_TEXT), ("assistant", "好的，以下是實作計畫：1. 分析 2. 修改", {"model": "m1"}), ("assistant", "pytest: 12 passed", {"model": "m1"}), ("user", "謝謝，沒問題")],
        tools=[(2, "update_plan", None, None), (3, "Bash", None, None), (3, "Edit", "/a.py", None)],
    )
    s2 = rich_session(
        "HOST-A", "alice",
        [("user", "/review 看看這個"), ("assistant", "ok", {"skill": "code-reviewer", "model": "m2"})],
        tools=[(2, "Skill", None, "code-reviewer")],
    )
    return s1, s2


def _run(admin):
    now = datetime.now(timezone.utc)
    r = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json={"periodFrom": (now - timedelta(days=7)).isoformat(), "periodTo": (now + timedelta(days=1)).isoformat()})
    assert r.status_code == 202 and r.json()["status"] == "succeeded", r.text
    return r.json()


def _get(c, url, **params):
    return c.get(url, params=params)


# ---------------------------------------------------------------- 篩選與分頁

def test_lists_own_evidence_with_facets_and_run_info(client, admin, people, alice_sessions):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    body = _get(ca, "/api/coach/me/evidence", limit=200).json()
    assert body["subjectCode"].startswith("U-") and body["run"]["status"] == "succeeded"
    assert body["total"] == len(body["items"]) and body["total"] > 0
    first = body["items"][0]
    assert set(first) >= {"id", "behavior", "label", "source", "sessionId", "observation", "confidence", "detector", "ts", "hasMessage", "hasTool", "evidenceType"}
    assert all(i["observation"].startswith("觀察到") and 0 <= i["confidence"] <= 1 for i in body["items"])
    assert {"behavior", "source", "detector"} <= set(body["facets"]) and body["facets"]["source"] == {"claude-code": body["total"]}
    # 面向數量加總等於未篩選的總數
    assert sum(body["facets"]["behavior"].values()) == body["total"]
    # 排序：時間新到舊
    ts = [i["ts"] for i in body["items"] if i["ts"]]
    assert ts == sorted(ts, reverse=True)


def test_filters_narrow_results_and_facets_ignore_their_own_filter(client, admin, people, alice_sessions):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    allb = _get(ca, "/api/coach/me/evidence", limit=200).json()
    only = _get(ca, "/api/coach/me/evidence", behavior="task_planning", limit=200).json()
    assert 0 < only["total"] < allb["total"] and {i["behavior"] for i in only["items"]} == {"task_planning"}
    assert only["facets"]["behavior"] == allb["facets"]["behavior"]  # 行為面向不受自己的篩選影響
    hi = _get(ca, "/api/coach/me/evidence", minConfidence=0.8, limit=200).json()
    assert hi["total"] > 0 and all(i["confidence"] >= 0.8 for i in hi["items"]) and hi["total"] < allb["total"]
    rule = _get(ca, "/api/coach/me/evidence", detector="rule", limit=200).json()
    assert rule["total"] == allb["total"]  # LLM 停用 → 全部都是規則
    assert _get(ca, "/api/coach/me/evidence", detector="llm").json()["total"] == 0
    assert _get(ca, "/api/coach/me/evidence", source="codex").json()["total"] == 0
    combo = _get(ca, "/api/coach/me/evidence", behavior="skill_invocation", source="claude-code", limit=200).json()
    assert combo["total"] > 0 and all(i["behavior"] == "skill_invocation" and i["source"] == "claude-code" for i in combo["items"])


def test_time_range_filter(client, admin, people, alice_sessions):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    now = datetime.now(timezone.utc)
    assert _get(ca, "/api/coach/me/evidence", **{"from": (now - timedelta(days=1)).isoformat(), "to": (now + timedelta(days=1)).isoformat()}).json()["total"] > 0
    assert _get(ca, "/api/coach/me/evidence", **{"from": (now - timedelta(days=30)).isoformat(), "to": (now - timedelta(days=20)).isoformat()}).json()["total"] == 0
    assert _get(ca, "/api/coach/me/evidence", **{"from": (now + timedelta(days=1)).isoformat(), "to": (now - timedelta(days=1)).isoformat()}).status_code == 400


def test_pagination_is_stable_and_complete(client, admin, people, alice_sessions):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    full = _get(ca, "/api/coach/me/evidence", limit=200).json()
    ids = []
    for off in range(0, full["total"], 5):
        page = _get(ca, "/api/coach/me/evidence", limit=5, offset=off).json()
        assert page["total"] == full["total"] and len(page["items"]) <= 5
        ids += [i["id"] for i in page["items"]]
    assert ids == [i["id"] for i in full["items"]] and len(set(ids)) == len(ids)  # 不重複、不遺漏
    assert _get(ca, "/api/coach/me/evidence", limit=5, offset=full["total"] + 50).json()["items"] == []
    assert _get(ca, "/api/coach/me/evidence", limit=201).status_code == 422
    assert _get(ca, "/api/coach/me/evidence", offset=-1).status_code == 422


def test_bad_filter_values_rejected(client, people):
    ca = new_session(client, "alice", "alice-pw")
    assert _get(ca, "/api/coach/me/evidence", behavior="nope").status_code == 400
    assert _get(ca, "/api/coach/me/evidence", detector="magic").status_code == 400
    assert _get(ca, "/api/coach/me/evidence", minConfidence=1.5).status_code == 422


def test_no_run_yet_returns_empty_not_error(client, people):
    ca = new_session(client, "alice", "alice-pw")
    body = _get(ca, "/api/coach/me/evidence").json()
    assert body["run"] is None and body["items"] == [] and body["total"] == 0


def test_user_without_evidence_sees_empty_list(client, admin, people, alice_sessions):
    _run(admin)
    insert_user(client, "dave", "dave-pw")  # 沒有對應任何電腦帳號 → 沒有任務也沒有證據
    cd = new_session(client, "dave", "dave-pw")
    body = _get(cd, "/api/coach/me/evidence").json()
    assert body["run"]["status"] == "succeeded" and body["total"] == 0 and body["items"] == [] and body["facets"]["behavior"] == {}


# ---------------------------------------------------------------- 授權與稽核（FR-004）

def test_permission_matrix_for_evidence(client, admin, people, alice_sessions):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    cb = new_session(client, "bob", "bob-pw")
    a = people["alice"]
    assert ca.get(f"/api/coach/subjects/{a}/evidence").status_code == 200
    assert cb.get(f"/api/coach/subjects/{a}/evidence").status_code == 403
    assert cb.get("/api/coach/subjects/99999/evidence").status_code == 403
    assert admin.get(f"/api/coach/subjects/{a}/evidence").status_code == 200
    assert admin.get("/api/coach/subjects/99999/evidence").status_code == 404
    anon = TestClient(client.app)
    assert anon.get("/api/coach/me/evidence").status_code == 401
    assert anon.get(f"/api/coach/subjects/{a}/evidence").status_code == 401
    # 管理員看到的與本人相同
    assert admin.get(f"/api/coach/subjects/{a}/evidence", params={"limit": 200}).json()["total"] == _get(ca, "/api/coach/me/evidence", limit=200).json()["total"]


def test_other_users_evidence_never_leaks(client, admin, people, alice_sessions, rich_session):
    rich_session("HOST-A", "bob", [("user", "請先規劃再跑測試"), ("assistant", "ok", {"model": "bx"})], tools=[(2, "update_plan", None, None)], source="codex")
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    body = _get(ca, "/api/coach/me/evidence", limit=200).json()
    assert {i["source"] for i in body["items"]} == {"claude-code"}  # bob 是 codex
    assert all(i["sessionId"] in {*alice_sessions, "S-ALICE-1"} for i in body["items"])  # 含 seed 的 alice session


def test_access_is_audited_with_filters_but_no_content(client, admin, people, alice_sessions):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    cb = new_session(client, "bob", "bob-pw")
    _get(ca, "/api/coach/me/evidence", behavior="task_planning")
    cb.get(f"/api/coach/subjects/{people['alice']}/evidence")
    log = admin.get("/api/admin/coach/access-log", params={"action": "subject.evidence"}).json()
    assert len(log) == 2 and {(e["actor"], e["allowed"]) for e in log} == {("alice", True), ("bob", False)}
    allowed = next(e for e in log if e["allowed"])
    assert allowed["detail"]["behavior"] == "task_planning"
    assert "報表" not in str(log)


# ---------------------------------------------------------------- 跳到原始訊息

def _items(c, **params):
    return _get(c, "/api/coach/me/evidence", limit=200, **params).json()["items"]


def test_source_jump_shows_masked_message_tools_and_context(client, admin, people, alice_sessions):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    item = next(i for i in _items(ca, behavior="task_planning") if i["ruleKey"] == "plan.user")
    src = ca.get(f"/api/coach/me/evidence/{item['id']}/source").json()
    assert src["evidenceId"] == item["id"] and src["sessionId"] == item["sessionId"]
    assert src["message"]["role"] == "user" and src["message"]["text"] == PLAN_TEXT and src["message"]["truncated"] is False
    assert src["observation"].startswith("觀察到") and src["subjectCode"].startswith("U-")
    assert any(c["role"] == "assistant" for c in src["context"]) and all(len(c["text"]) <= 300 for c in src["context"])


def test_tool_evidence_marks_the_evidencing_tool(client, admin, people, alice_sessions):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    item = next(i for i in _items(ca, behavior="task_planning") if i["ruleKey"] == "plan.tool")
    assert item["hasTool"] and item["hasMessage"]
    src = ca.get(f"/api/coach/me/evidence/{item['id']}/source").json()
    names = {t["name"]: t for t in src["tools"]}
    assert names["update_plan"]["isEvidence"] is True
    assert src["message"]["role"] == "assistant"


def test_session_pattern_evidence_has_no_single_source_message(client, admin, people, alice_sessions):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    item = next(i for i in _items(ca, behavior="tool_utilization") if i["evidenceType"] == "session_pattern")
    assert item["hasMessage"] is False
    src = ca.get(f"/api/coach/me/evidence/{item['id']}/source").json()
    assert src["message"] is None and src["tools"] == []


def test_source_jump_authorization_and_isolation(client, admin, people, alice_sessions):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    cb = new_session(client, "bob", "bob-pw")
    item = _items(ca)[0]
    a = people["alice"]
    assert cb.get(f"/api/coach/subjects/{a}/evidence/{item['id']}/source").status_code == 403
    assert admin.get(f"/api/coach/subjects/{a}/evidence/{item['id']}/source").status_code == 200
    # bob 不能用自己的入口讀 alice 的證據 id（證據必須屬於呼叫的主體）
    assert cb.get(f"/api/coach/me/evidence/{item['id']}/source").status_code == 404
    assert admin.get(f"/api/coach/subjects/{people['bob']}/evidence/{item['id']}/source").status_code == 404
    assert ca.get("/api/coach/me/evidence/999999/source").status_code == 404
    assert TestClient(client.app).get(f"/api/coach/me/evidence/{item['id']}/source").status_code == 401
    logs = admin.get("/api/admin/coach/access-log", params={"action": "subject.evidence.source"}).json()
    assert any(not e["allowed"] for e in logs) and any(e["allowed"] and e["detail"]["evidenceId"] == item["id"] for e in logs)


def test_source_is_refused_when_message_no_longer_belongs_to_subject(client, admin, people, alice_sessions):
    """縱深防禦：即使證據列存在，若對應的電腦帳號已不屬於該使用者，就不得顯示原始訊息。"""
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    item = next(i for i in _items(ca) if i["hasMessage"])
    with client.app.state.pools.write.connection() as conn:
        conn.execute("DELETE FROM user_machine WHERE user_id = %s", (people["alice"],))
    assert ca.get(f"/api/coach/me/evidence/{item['id']}/source").status_code == 404


def test_long_message_is_truncated_and_flagged(client, admin, people, rich_session):
    rich_session("HOST-A", "alice", [("user", "請先規劃一下 " + "字" * 6000), ("assistant", "好", {"model": "m"})])
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    item = next(i for i in _items(ca, behavior="task_planning") if i["ruleKey"] == "plan.user")
    m = ca.get(f"/api/coach/me/evidence/{item['id']}/source").json()["message"]
    assert len(m["text"]) == 4000 and m["truncated"] is True


def test_source_endpoint_never_includes_other_sessions_secrets(client, admin, people, alice_sessions, rich_session):
    rich_session("HOST-A", "bob", [("user", "BOBS-PRIVATE-TEXT 請先規劃"), ("assistant", "ok")], source="codex")
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    for item in _items(ca):
        if item["hasMessage"]:
            assert "BOBS-PRIVATE-TEXT" not in ca.get(f"/api/coach/me/evidence/{item['id']}/source").text
