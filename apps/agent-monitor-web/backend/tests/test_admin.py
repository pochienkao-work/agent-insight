import pytest
from fastapi.testclient import TestClient

from app import security
from tests.conftest import insert_user, login

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD


@pytest.fixture()
def admin(client):
    """以 admin 登入的用戶端（與 client 共用同一個應用程式）。"""
    c = TestClient(client.app)
    assert login(c, "admin", ADMIN_PW).status_code == 200
    return c


def _create(admin, account="alice", password="alice-pw", name="愛麗絲"):
    return admin.post("/api/admin/users", json={"account": account, "displayName": name, "password": password})


# ---- 授權 ----

def test_all_admin_endpoints_reject_anonymous_and_non_admin(client):
    insert_user(client, "alice", "alice-pw")
    calls = [
        ("get", "/api/admin/users", None),
        ("post", "/api/admin/users", {"account": "x", "password": "abcd"}),
        ("get", "/api/admin/users/1", None),
        ("patch", "/api/admin/users/1", {"isActive": False}),
        ("delete", "/api/admin/users/1", None),
        ("post", "/api/admin/users/1/password", {"newPassword": "abcd"}),
        ("post", "/api/admin/users/1/machines", {"hostname": "a", "osUser": "b"}),
        ("put", "/api/admin/machines/1", {"hostname": "a", "osUser": "b"}),
        ("delete", "/api/admin/machines/1", None),
        ("get", "/api/admin/known-machines", None),
    ]
    anon = TestClient(client.app)
    for method, url, body in calls:
        assert getattr(anon, method)(url, **({"json": body} if body else {})).status_code == 401, (method, url)
    login(client, "alice", "alice-pw")
    for method, url, body in calls:
        assert getattr(client, method)(url, **({"json": body} if body else {})).status_code == 403, (method, url)


# ---- 使用者 CRUD ----

def test_create_list_update_delete_user(admin):
    r = _create(admin)
    assert r.status_code == 201
    u = r.json()
    assert u["account"] == "alice" and u["role"] == "user" and u["isActive"] is True and u["machines"] == []
    assert "password" not in str(u).lower().replace("passwordreset", "")
    assert [x["account"] for x in admin.get("/api/admin/users").json()] == ["admin", "alice"]
    p = admin.patch(f"/api/admin/users/{u['id']}", json={"displayName": "Alice W"}).json()
    assert p["displayName"] == "Alice W" and p["isActive"] is True
    assert admin.patch(f"/api/admin/users/{u['id']}", json={"isActive": False}).json()["isActive"] is False
    assert admin.delete(f"/api/admin/users/{u['id']}").status_code == 204
    assert admin.get(f"/api/admin/users/{u['id']}").status_code == 404


def test_list_never_exposes_password_hash(admin):
    _create(admin)
    text = admin.get("/api/admin/users").text
    assert "scrypt" not in text and "password_hash" not in text and "passwordHash" not in text


def test_created_user_can_login_with_initial_password(admin, client):
    _create(admin, "bob", "bob-initial")
    c = TestClient(client.app)
    assert login(c, "bob", "bob-initial").status_code == 200


def test_duplicate_account_conflict_case_insensitive(admin):
    assert _create(admin, "alice").status_code == 201
    assert _create(admin, "ALICE").status_code == 409
    assert _create(admin, "Admin").status_code == 409


@pytest.mark.parametrize(
    "payload",
    [
        {"account": "", "password": "abcd"},
        {"account": "bad name", "password": "abcd"},
        {"account": "a" * 65, "password": "abcd"},
        {"account": "ok", "password": "abc"},
        {"account": "ok", "password": "x" * 129},
    ],
)
def test_create_validation(admin, payload):
    assert admin.post("/api/admin/users", json=payload).status_code in (400, 422)


# ---- admin 保護 ----

def test_admin_cannot_be_deleted_or_disabled(admin):
    admin_id = next(u["id"] for u in admin.get("/api/admin/users").json() if u["account"] == "admin")
    assert admin.delete(f"/api/admin/users/{admin_id}").status_code == 400
    assert admin.patch(f"/api/admin/users/{admin_id}", json={"isActive": False}).status_code == 400
    assert admin.get(f"/api/admin/users/{admin_id}").json()["isActive"] is True
    # 仍可改顯示名稱
    assert admin.patch(f"/api/admin/users/{admin_id}", json={"displayName": "Root"}).status_code == 200


# ---- 重設密碼 ----

def test_reset_password_invalidates_old_password_and_sessions(admin, client):
    uid = _create(admin, "alice", "old-pw1").json()["id"]
    c = TestClient(client.app)
    login(c, "alice", "old-pw1")
    assert c.get("/api/auth/me").status_code == 200
    assert admin.post(f"/api/admin/users/{uid}/password", json={"newPassword": "brand-new"}).status_code == 200
    assert c.get("/api/auth/me").status_code == 401
    fresh = TestClient(client.app)
    assert login(fresh, "alice", "old-pw1").status_code == 401
    assert login(fresh, "alice", "brand-new").status_code == 200
    assert admin.post(f"/api/admin/users/{uid}/password", json={"newPassword": "abc"}).status_code == 400
    assert admin.post("/api/admin/users/99999/password", json={"newPassword": "abcdef"}).status_code == 404


def test_deactivated_or_deleted_user_loses_session(admin, client):
    uid = _create(admin, "alice", "alice-pw").json()["id"]
    c = TestClient(client.app)
    login(c, "alice", "alice-pw")
    admin.patch(f"/api/admin/users/{uid}", json={"isActive": False})
    assert c.get("/api/auth/me").status_code == 401
    assert login(TestClient(client.app), "alice", "alice-pw").status_code == 401
    admin.patch(f"/api/admin/users/{uid}", json={"isActive": True})
    assert login(TestClient(client.app), "alice", "alice-pw").status_code == 200


# ---- （電腦, 帳號）對應 ----

def test_machine_crud_and_multiple_per_user(admin):
    uid = _create(admin).json()["id"]
    r = admin.post(f"/api/admin/users/{uid}/machines", json={"hostname": "  RD32-NB ", "osUser": "user"})
    assert r.status_code == 201
    assert r.json()["machines"][0]["hostname"] == "RD32-NB"  # 去除前後空白
    admin.post(f"/api/admin/users/{uid}/machines", json={"hostname": "PC-2", "osUser": "alice"})
    machines = admin.get(f"/api/admin/users/{uid}").json()["machines"]
    assert [m["hostname"] for m in machines] == ["PC-2", "RD32-NB"]
    mid = machines[0]["id"]
    upd = admin.put(f"/api/admin/machines/{mid}", json={"hostname": "PC-3", "osUser": "alice"})
    assert upd.status_code == 200 and "PC-3" in [m["hostname"] for m in upd.json()["machines"]]
    assert admin.delete(f"/api/admin/machines/{mid}").status_code == 204
    assert admin.delete(f"/api/admin/machines/{mid}").status_code == 404
    assert admin.put("/api/admin/machines/99999", json={"hostname": "a", "osUser": "b"}).status_code == 404


def test_machine_unique_across_users_and_names_owner(admin):
    a = _create(admin, "alice").json()["id"]
    b = _create(admin, "bob").json()["id"]
    assert admin.post(f"/api/admin/users/{a}/machines", json={"hostname": "RD32-NB", "osUser": "User"}).status_code == 201
    dup = admin.post(f"/api/admin/users/{b}/machines", json={"hostname": "rd32-nb", "osUser": "USER"})  # 不分大小寫
    assert dup.status_code == 409 and "alice" in dup.json()["detail"]
    same_user = admin.post(f"/api/admin/users/{a}/machines", json={"hostname": "RD32-NB", "osUser": "user"})
    assert same_user.status_code == 409
    other = admin.post(f"/api/admin/users/{b}/machines", json={"hostname": "RD32-NB", "osUser": "other"})
    assert other.status_code == 201  # 同電腦不同帳號可歸不同人
    mid = admin.get(f"/api/admin/users/{b}").json()["machines"][0]["id"]
    clash = admin.put(f"/api/admin/machines/{mid}", json={"hostname": "RD32-NB", "osUser": "user"})
    assert clash.status_code == 409 and "alice" in clash.json()["detail"]
    ok_self = admin.put(f"/api/admin/machines/{mid}", json={"hostname": "RD32-NB", "osUser": "OTHER"})
    assert ok_self.status_code == 200  # 改成自己原本的組合（僅大小寫不同）不算衝突


@pytest.mark.parametrize(
    "body",
    [
        {"hostname": "", "osUser": "u"},
        {"hostname": "h", "osUser": "   "},
        {"hostname": "h\nx", "osUser": "u"},
        {"hostname": "h" * 256, "osUser": "u"},
    ],
)
def test_machine_validation(admin, body):
    uid = _create(admin).json()["id"]
    assert admin.post(f"/api/admin/users/{uid}/machines", json=body).status_code == 422


def test_machine_on_missing_user_404(admin):
    assert admin.post("/api/admin/users/99999/machines", json={"hostname": "a", "osUser": "b"}).status_code == 404


def test_delete_user_cascades_machines_only_in_web(admin, client):
    uid = _create(admin).json()["id"]
    admin.post(f"/api/admin/users/{uid}/machines", json={"hostname": "RD32-NB", "osUser": "user"})
    with client.app.state.pools.read.connection() as conn:
        before = conn.execute("SELECT count(*) FROM public.session").fetchone()[0]
    admin.delete(f"/api/admin/users/{uid}")
    with client.app.state.pools.write.connection() as conn:
        assert conn.execute("SELECT count(*) FROM user_machine").fetchone()[0] == 0
    with client.app.state.pools.read.connection() as conn:
        assert conn.execute("SELECT count(*) FROM public.session").fetchone()[0] == before  # AgentMonitor 資料不動


def test_known_machines_lists_agentmonitor_identities_with_owner(admin, client):
    with client.app.state.pools.read.connection() as conn:
        real = conn.execute("SELECT DISTINCT hostname, os_user FROM public.session").fetchall()
    rows = admin.get("/api/admin/known-machines").json()
    assert {(r["hostname"], r["osUser"]) for r in rows} == {tuple(x) for x in real}
    if rows:
        uid = _create(admin).json()["id"]
        admin.post(f"/api/admin/users/{uid}/machines", json={"hostname": rows[0]["hostname"].lower(), "osUser": rows[0]["osUser"].upper()})
        again = admin.get("/api/admin/known-machines").json()
        assert next(r for r in again if r["hostname"] == rows[0]["hostname"] and r["osUser"] == rows[0]["osUser"])["owner"] == "alice"
