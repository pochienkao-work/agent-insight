"""Agent Coaching 基礎（step-002）：身分合併、團隊與歷史、個人層級授權、存取稽核。

使用 conftest 的暫時資料庫（AgentMonitor 表結構＋假資料 alice／bob／carol）。
"""
from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone

import psycopg
import pytest
from fastapi.testclient import TestClient

from app import security
from app.coach.identity import subject_code
from tests.conftest import add_machine, insert_user, login, new_session

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD


@pytest.fixture()
def admin(client):
    c = TestClient(client.app)
    assert login(c, "admin", ADMIN_PW).status_code == 200
    return c


def _team(admin, name="研發一組", description=""):
    r = admin.post("/api/admin/coach/teams", json={"name": name, "description": description})
    assert r.status_code == 201, r.text
    return r.json()


def _add_member(admin, team_id, user_id, valid_from=None):
    body = {"userId": user_id}
    if valid_from:
        body["validFrom"] = valid_from
    return admin.post(f"/api/admin/coach/teams/{team_id}/members", json=body)


def _log(admin, **params):
    r = admin.get("/api/admin/coach/access-log", params=params)
    assert r.status_code == 200, r.text
    return r.json()


# ---- migration ----

def test_migration_creates_coach_tables_in_web_schema_only(client):
    schema = client.settings.web_schema
    with psycopg.connect(client.settings.conninfo()) as conn:
        web = {r[0] for r in conn.execute("SELECT table_name FROM information_schema.tables WHERE table_schema=%s", (schema,))}
        public = {r[0] for r in conn.execute("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")}
        applied = {r[0] for r in conn.execute(f'SELECT version FROM "{schema}".schema_migrations')}
    assert {"coach_team", "coach_team_member", "coach_access_log"} <= web
    assert not any(t.startswith("coach_") for t in public), "coach_* 不得建立在 public（AgentMonitor）"
    assert "002_coach_foundation" in applied


# ---- 授權：未登入與一般使用者不得使用管理者端點 ----

def test_coach_admin_endpoints_reject_anonymous_and_non_admin(client):
    insert_user(client, "alice", "alice-pw")
    calls = [
        ("get", "/api/admin/coach/teams", None),
        ("post", "/api/admin/coach/teams", {"name": "x"}),
        ("patch", "/api/admin/coach/teams/1", {"isActive": False}),
        ("get", "/api/admin/coach/teams/1/members", None),
        ("post", "/api/admin/coach/teams/1/members", {"userId": 1}),
        ("post", "/api/admin/coach/teams/1/members/1/end", {}),
        ("get", "/api/admin/coach/unmapped", None),
        ("get", "/api/admin/coach/access-log", None),
    ]
    anon = TestClient(client.app)
    for method, url, body in calls:
        assert getattr(anon, method)(url, **({"json": body} if body is not None else {})).status_code == 401, (method, url)
    login(client, "alice", "alice-pw")
    for method, url, body in calls:
        assert getattr(client, method)(url, **({"json": body} if body is not None else {})).status_code == 403, (method, url)


# ---- 團隊 ----

def test_team_create_list_update_and_duplicate_name(admin):
    t = _team(admin, "研發一組", "核心團隊")
    assert t["name"] == "研發一組" and t["isActive"] is True and t["currentMembers"] == 0
    assert admin.post("/api/admin/coach/teams", json={"name": "研發一組"}).status_code == 409
    assert admin.post("/api/admin/coach/teams", json={"name": "  "}).status_code == 422
    t2 = _team(admin, "ABC")
    assert admin.post("/api/admin/coach/teams", json={"name": "abc"}).status_code == 409  # 不分大小寫
    p = admin.patch(f"/api/admin/coach/teams/{t['id']}", json={"name": "研發甲組", "isActive": False})
    assert p.status_code == 200 and p.json()["name"] == "研發甲組" and p.json()["isActive"] is False
    assert admin.patch(f"/api/admin/coach/teams/{t['id']}", json={"name": "abc"}).status_code == 409
    assert [x["name"] for x in admin.get("/api/admin/coach/teams").json()] == ["ABC", "研發甲組"]
    assert admin.patch("/api/admin/coach/teams/99999", json={"isActive": True}).status_code == 404
    assert t2["id"] != t["id"]


def test_cannot_add_member_to_inactive_team_or_unknown_user(client, admin):
    uid = insert_user(client, "alice", "alice-pw")
    t = _team(admin)
    assert _add_member(admin, t["id"], 99999).status_code == 404
    assert _add_member(admin, 99999, uid).status_code == 404
    admin.patch(f"/api/admin/coach/teams/{t['id']}", json={"isActive": False})
    assert _add_member(admin, t["id"], uid).status_code == 400


def test_team_membership_history_is_kept_and_queryable_by_date(client, admin):
    uid = insert_user(client, "alice", "alice-pw")
    t = _team(admin)
    tid = t["id"]
    assert _add_member(admin, tid, uid, "2026-01-01").status_code == 201
    first = admin.get(f"/api/admin/coach/teams/{tid}/members").json()["members"][0]
    assert admin.post(f"/api/admin/coach/teams/{tid}/members/{first['id']}/end", json={"validTo": "2026-03-01"}).status_code == 200
    # 重複結束
    assert admin.post(f"/api/admin/coach/teams/{tid}/members/{first['id']}/end", json={"validTo": "2026-03-05"}).status_code == 409
    # 結束後可再加入（新區間），歷史保留兩筆
    assert _add_member(admin, tid, uid, "2026-04-01").status_code == 201
    allm = admin.get(f"/api/admin/coach/teams/{tid}/members").json()["members"]
    assert len(allm) == 2
    assert {m["validFrom"] for m in allm} == {"2026-01-01", "2026-04-01"}
    at = lambda d: admin.get(f"/api/admin/coach/teams/{tid}/members", params={"at": d}).json()["members"]  # noqa: E731
    assert len(at("2026-02-01")) == 1 and at("2026-02-01")[0]["validTo"] == "2026-03-01"
    assert at("2026-03-01") == []  # valid_to 不含
    assert at("2026-03-15") == []
    assert len(at("2026-04-01")) == 1 and at("2026-04-01")[0]["validTo"] is None
    # 目前有效人數：第二期間從 2026-04-01 開始，今天(>=2026-11-02)仍有效
    assert admin.get("/api/admin/coach/teams").json()[0]["currentMembers"] == 1


def test_overlapping_membership_rejected_and_invalid_end_date(client, admin):
    uid = insert_user(client, "alice", "alice-pw")
    tid = _team(admin)["id"]
    assert _add_member(admin, tid, uid, "2026-01-01").status_code == 201
    assert _add_member(admin, tid, uid, "2026-02-01").status_code == 409  # 仍有效中
    m = admin.get(f"/api/admin/coach/teams/{tid}/members").json()["members"][0]
    assert admin.post(f"/api/admin/coach/teams/{tid}/members/{m['id']}/end", json={"validTo": "2026-01-01"}).status_code == 400
    assert admin.post(f"/api/admin/coach/teams/{tid}/members/{m['id']}/end", json={"validTo": "2025-12-01"}).status_code == 400
    assert admin.post(f"/api/admin/coach/teams/{tid}/members/99999/end", json={}).status_code == 404
    assert admin.post(f"/api/admin/coach/teams/{tid}/members/{m['id']}/end", json={"validTo": "2026-06-01"}).status_code == 200
    # 新區間若與舊區間重疊（開始日早於舊區間結束日）要拒絕
    assert _add_member(admin, tid, uid, "2026-05-01").status_code == 409
    assert _add_member(admin, tid, uid, "2026-06-01").status_code == 201


def test_same_user_can_be_in_different_teams(client, admin):
    uid = insert_user(client, "alice", "alice-pw")
    a, b = _team(admin, "A")["id"], _team(admin, "B")["id"]
    assert _add_member(admin, a, uid, "2026-01-01").status_code == 201
    assert _add_member(admin, b, uid, "2026-01-01").status_code == 201


# ---- 身分合併 ----

def test_identity_merges_multiple_machines_and_ignores_case(client, admin, insert_public_session):
    uid = insert_user(client, "alice", "alice-pw")
    add_machine(client, uid, "host-a", "ALICE")  # 與 seed 的 HOST-A / alice 大小寫不同
    insert_public_session("HOST-X", "alice2", n_user=2, n_asst=3)  # 同一人另一台電腦
    add_machine(client, uid, "HOST-X", "alice2")
    c = new_session(client, "alice", "alice-pw")
    body = c.get("/api/coach/me").json()
    assert len(body["machines"]) == 2
    u = body["usage"]
    # seed 的 alice：1 個 session、2 user、2 assistant；加上 HOST-X：1 個 session、2 user、3 assistant
    assert u["machines"] == 2 and u["sessions"] == 2
    assert u["userMessages"] == 4 and u["assistantMessages"] == 5
    assert [s["source"] for s in u["sources"]] == ["claude-code"]
    assert u["firstTs"] and u["lastTs"]


def test_identity_never_includes_other_users_data(client):
    a = insert_user(client, "alice", "alice-pw")
    b = insert_user(client, "bob", "bob-pw")
    add_machine(client, a, "HOST-A", "alice")
    add_machine(client, b, "HOST-A", "bob")
    ca = new_session(client, "alice", "alice-pw")
    u = ca.get("/api/coach/me").json()["usage"]
    assert u["sessions"] == 1 and [s["source"] for s in u["sources"]] == ["claude-code"]
    cb = new_session(client, "bob", "bob-pw")
    ub = cb.get("/api/coach/me").json()["usage"]
    assert ub["sessions"] == 1 and [s["source"] for s in ub["sources"]] == ["codex"]


def test_user_without_machines_gets_empty_usage_not_everything(client):
    insert_user(client, "dave", "dave-pw")
    c = new_session(client, "dave", "dave-pw")
    body = c.get("/api/coach/me").json()
    assert body["machines"] == [] and body["usage"]["sessions"] == 0 and body["usage"]["sources"] == []


def test_unmapped_lists_identities_without_owner(client, admin):
    a = insert_user(client, "alice", "alice-pw")
    add_machine(client, a, "host-a", "ALICE")  # 大小寫不同仍視為已對應
    rows = admin.get("/api/admin/coach/unmapped").json()
    keys = {(r["hostname"], r["osUser"]) for r in rows}
    assert ("HOST-A", "alice") not in keys
    assert {("HOST-A", "bob"), ("HOST-B", "carol")} <= keys
    carol = next(r for r in rows if r["osUser"] == "carol")
    assert carol["sessions"] == 2 and carol["sources"] == ["claude-code", "gemini"]


# ---- 個人層級授權（FR-004） ----

def test_permission_matrix_for_subject_identity(client, admin):
    a = insert_user(client, "alice", "alice-pw")
    b = insert_user(client, "bob", "bob-pw")
    add_machine(client, a, "HOST-A", "alice")
    ca = new_session(client, "alice", "alice-pw")
    # 本人
    assert ca.get(f"/api/coach/subjects/{a}/identity").status_code == 200
    # 他人（存在）與不存在的使用者都是 403，不洩漏是否存在
    assert ca.get(f"/api/coach/subjects/{b}/identity").status_code == 403
    assert ca.get("/api/coach/subjects/99999/identity").status_code == 403
    # 管理員可看任何人；不存在 404
    assert admin.get(f"/api/coach/subjects/{a}/identity").status_code == 200
    assert admin.get(f"/api/coach/subjects/{b}/identity").status_code == 200
    assert admin.get("/api/coach/subjects/99999/identity").status_code == 404
    # 未登入
    anon = TestClient(client.app)
    assert anon.get("/api/coach/me").status_code == 401
    assert anon.get(f"/api/coach/subjects/{a}/identity").status_code == 401


def test_subject_code_is_pseudonymous_and_stable(client, admin):
    a = insert_user(client, "alice", "alice-pw")
    ca = new_session(client, "alice", "alice-pw")
    code1 = ca.get("/api/coach/me").json()["subjectCode"]
    code2 = admin.get(f"/api/coach/subjects/{a}/identity").json()["subjectCode"]
    assert code1 == code2 and re.fullmatch(r"U-[0-9a-f]{10}", code1)
    assert "alice" not in code1  # 代號不含帳號


def test_subject_code_depends_on_secret_key():
    assert subject_code("k1" * 20, 5) == subject_code("k1" * 20, 5)
    assert subject_code("k1" * 20, 5) != subject_code("k2" * 20, 5)
    assert subject_code("k1" * 20, 5) != subject_code("k1" * 20, 6)


# ---- 稽核 ----

def test_every_subject_access_is_audited_including_denied(client, admin):
    a = insert_user(client, "alice", "alice-pw")
    b = insert_user(client, "bob", "bob-pw")
    ca = new_session(client, "alice", "alice-pw")
    ca.get("/api/coach/me")
    ca.get(f"/api/coach/subjects/{b}/identity")  # 被拒絕
    admin.get(f"/api/coach/subjects/{a}/identity")
    log = _log(admin, action="subject.identity")
    assert len(log) == 3
    by_actor = {(e["actor"], e["allowed"]) for e in log}
    assert by_actor == {("alice", True), ("alice", False), ("admin", True)}
    denied = next(e for e in log if e["allowed"] is False)
    assert denied["subjectCode"] == subject_code(client.settings.secret_key, b)
    # 稽核輸出不含帳號以外的個資；subject 以代號呈現
    assert all("subjectCode" in e and "subjectUserId" not in e for e in log)
    # 依對象篩選
    only_b = _log(admin, subject=b)
    assert len(only_b) == 1 and only_b[0]["allowed"] is False


def test_admin_changes_are_audited(client, admin):
    uid = insert_user(client, "alice", "alice-pw")
    t = _team(admin, "研發一組")
    admin.patch(f"/api/admin/coach/teams/{t['id']}", json={"name": "研發甲組"})
    _add_member(admin, t["id"], uid, "2026-01-01")
    m = admin.get(f"/api/admin/coach/teams/{t['id']}/members").json()["members"][0]
    admin.post(f"/api/admin/coach/teams/{t['id']}/members/{m['id']}/end", json={"validTo": "2026-02-01"})
    actions = [e["action"] for e in _log(admin)]
    for expected in ("team.create", "team.update", "team.member.add", "team.member.end"):
        assert expected in actions, expected
    upd = next(e for e in _log(admin, action="team.update"))
    assert upd["detail"]["changes"]["name"] == {"from": "研發一組", "to": "研發甲組"}
    # 稽核本身只有管理員能讀
    insert_user(client, "bob", "bob-pw")
    cb = new_session(client, "bob", "bob-pw")
    assert cb.get("/api/admin/coach/access-log").status_code == 403


def test_audit_detail_contains_no_message_content(client, admin):
    a = insert_user(client, "alice", "alice-pw")
    add_machine(client, a, "HOST-A", "alice")
    admin.get(f"/api/coach/subjects/{a}/identity")
    text = admin.get("/api/admin/coach/access-log").text
    assert "alpha" not in text  # seed 的對話內容關鍵字不得出現在稽核


def test_access_log_limit_validation(admin):
    assert admin.get("/api/admin/coach/access-log", params={"limit": 0}).status_code == 422
    assert admin.get("/api/admin/coach/access-log", params={"limit": 501}).status_code == 422


# ---- 唯讀保護：Coach 不得寫入 AgentMonitor 資料表 ----

def test_read_pool_still_cannot_write_agentmonitor_tables(client):
    pools = client.app.state.pools
    with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
        with pools.read.connection() as conn:
            conn.execute("DELETE FROM public.session")
