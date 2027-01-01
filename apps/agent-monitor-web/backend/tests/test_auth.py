import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import sql

from app import auth, security
from app.db import create_pools
from tests.conftest import insert_user, login


def test_admin_seeded_with_agentmonitor_default_when_no_hash(client):
    """開發資料庫沒有 AgentMonitor 管理者密碼雜湊紀錄 → admin 沿用程式預設值。"""
    r = login(client, "admin", security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD)
    assert r.status_code == 200
    body = r.json()
    assert body["account"] == "admin" and body["role"] == "admin" and body["machines"] == []
    assert "passwordHash" not in body and "password_hash" not in body and "scrypt" not in str(body)


def test_seed_is_idempotent_and_does_not_overwrite(client):
    pools = client.app.state.pools
    assert auth.seed_admin(pools) is False
    assert client.post("/api/auth/password", json={"currentPassword": "x", "newPassword": "yyyy"}).status_code == 401
    assert login(client, "admin", security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD).status_code == 200
    r = client.post(
        "/api/auth/password", json={"currentPassword": security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD, "newPassword": "NewAdmin-1"}
    )
    assert r.status_code == 200
    assert auth.seed_admin(pools) is False  # 重新播種不會把密碼改回去
    c2 = TestClient(client.app)
    assert login(c2, "admin", "NewAdmin-1").status_code == 200
    assert login(c2, "admin", security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD).status_code == 401


def test_seed_copies_agentmonitor_hash(web_settings):
    """方案 A：以 AgentMonitor 的雜湊為初始值（以注入的來源模擬已變更過密碼的共用庫）。"""
    from app import migrate

    migrate.apply_pending(web_settings)
    pools = create_pools(web_settings)
    try:
        copied = security.hash_password("Their-Custom-Pass")
        assert auth.seed_admin(pools, source_hash=lambda _p: copied) is True
        with pools.write.connection() as conn:
            stored = conn.execute("SELECT password_hash FROM app_user WHERE account = 'admin'").fetchone()[0]
        assert stored == copied  # 原樣複製
        assert auth.authenticate(pools, "admin", "Their-Custom-Pass") is not None
        assert auth.authenticate(pools, "admin", security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD) is None
    finally:
        pools.close()


def test_load_agent_monitor_hash_is_read_only_and_none_when_missing(client):
    assert auth.load_agent_monitor_admin_hash(client.app.state.pools) is None


def test_login_failures_are_uniform(client):
    insert_user(client, "alice", "alice-pw")
    insert_user(client, "off", "off-pw", active=False)
    msgs = set()
    for acct, pw in [("alice", "wrong"), ("nobody", "x"), ("off", "off-pw"), ("", ""), ("alice", "")]:
        r = login(client, acct, pw)
        assert r.status_code == 401
        msgs.add(r.json()["detail"])
    assert len(msgs) == 1


def test_no_lockout_after_many_failures(client):
    insert_user(client, "alice", "alice-pw")
    for _ in range(12):
        assert login(client, "alice", "bad").status_code == 401
    assert login(client, "alice", "alice-pw").status_code == 200


def test_login_is_case_insensitive_on_account(client):
    insert_user(client, "Alice", "alice-pw")
    assert login(client, "ALICE", "alice-pw").status_code == 200


def test_me_requires_login_and_lists_machines(client):
    assert client.get("/api/auth/me").status_code == 401
    uid = insert_user(client, "alice", "alice-pw")
    with client.app.state.pools.write.connection() as conn:
        conn.execute("INSERT INTO user_machine (user_id, hostname, os_user) VALUES (%s, 'PC-B', 'bob'), (%s, 'PC-A', 'al')", (uid, uid))
    assert login(client, "alice", "alice-pw").status_code == 200
    me = client.get("/api/auth/me").json()
    assert me["account"] == "alice" and me["role"] == "user"
    assert me["machines"] == [{"hostname": "PC-A", "osUser": "al"}, {"hostname": "PC-B", "osUser": "bob"}]
    assert "passwordHash" not in me and "password_hash" not in me


def test_cookie_flags(client):
    insert_user(client, "alice", "alice-pw")
    r = login(client, "alice", "alice-pw")
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie and "path=/" in cookie


def test_logout_clears_session(client):
    insert_user(client, "alice", "alice-pw")
    login(client, "alice", "alice-pw")
    assert client.get("/api/auth/me").status_code == 200
    client.post("/api/auth/logout")
    assert client.get("/api/auth/me").status_code == 401


def test_change_password_flow(client):
    insert_user(client, "alice", "alice-pw")
    login(client, "alice", "alice-pw")
    other = TestClient(client.app)
    login(other, "alice", "alice-pw")  # 另一個工作階段
    bad = client.post("/api/auth/password", json={"currentPassword": "nope", "newPassword": "newpass1"})
    assert bad.status_code == 400
    short = client.post("/api/auth/password", json={"currentPassword": "alice-pw", "newPassword": "abc"})
    assert short.status_code == 400
    same = client.post("/api/auth/password", json={"currentPassword": "alice-pw", "newPassword": "alice-pw"})
    assert same.status_code == 400
    ok = client.post("/api/auth/password", json={"currentPassword": "alice-pw", "newPassword": "newpass1"})
    assert ok.status_code == 200
    assert client.get("/api/auth/me").status_code == 200  # 目前工作階段延續
    assert other.get("/api/auth/me").status_code == 401  # 其他舊權杖失效
    fresh = TestClient(client.app)
    assert login(fresh, "alice", "alice-pw").status_code == 401
    assert login(fresh, "alice", "newpass1").status_code == 200


def test_disabled_user_session_is_rejected(client):
    uid = insert_user(client, "alice", "alice-pw")
    login(client, "alice", "alice-pw")
    with client.app.state.pools.write.connection() as conn:
        conn.execute("UPDATE app_user SET is_active = false WHERE id = %s", (uid,))
    assert client.get("/api/auth/me").status_code == 401


def test_tampered_or_foreign_cookie_rejected(client):
    client.cookies.set(auth.SESSION_COOKIE, "abc.def")
    assert client.get("/api/auth/me").status_code == 401
    forged = security.sign_token("z" * 32, 1, "x", 1)
    client.cookies.set(auth.SESSION_COOKIE, forged)
    assert client.get("/api/auth/me").status_code == 401


def test_require_admin_dependency(client):
    from fastapi import Depends

    @client.app.get("/api/_admin_only")
    def _admin_only(user=Depends(auth.require_admin)):
        return {"ok": True}

    insert_user(client, "alice", "alice-pw")
    assert client.get("/api/_admin_only").status_code == 401  # 未登入
    login(client, "alice", "alice-pw")
    assert client.get("/api/_admin_only").status_code == 403  # 非管理者
    c2 = TestClient(client.app)
    login(c2, "admin", security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD)
    assert c2.get("/api/_admin_only").status_code == 200


def test_default_password_flag(client):
    r = login(client, "admin", security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD)
    assert r.json()["defaultPassword"] is True and client.get("/api/auth/me").json()["defaultPassword"] is True
    client.post("/api/auth/password", json={"currentPassword": security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD, "newPassword": "Changed-1"})
    assert client.get("/api/auth/me").json()["defaultPassword"] is False
    insert_user(client, "alice", "alice-pw")
    c = TestClient(client.app)
    assert login(c, "alice", "alice-pw").json()["defaultPassword"] is False


def test_api_responses_are_not_cacheable(client):
    insert_user(client, "alice", "alice-pw")
    ok = login(client, "alice", "alice-pw")
    assert ok.headers["cache-control"] == "no-store"
    for url in ("/api/auth/me", "/api/data/overview", "/api/health", "/api/admin/users"):  # 含 200 與 403
        assert client.get(url).headers["cache-control"] == "no-store", url
    assert TestClient(client.app).get("/api/auth/me").headers["cache-control"] == "no-store"  # 401 也一樣
    assert login(TestClient(client.app), "alice", "wrong").headers["cache-control"] == "no-store"
