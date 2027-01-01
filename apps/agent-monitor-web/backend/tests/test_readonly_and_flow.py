"""QA 專項：AgentMonitor 資料表唯讀、資料路由只用唯讀池、端到端流程（FR-01 至 FR-06）。"""
from __future__ import annotations

import dataclasses
import re
from pathlib import Path

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import sql

from app import migrate, security
from app.db import create_pools
from app.main import create_app
from tests.conftest import login, new_session
from tests.seed import EXPECTED, SESSION_IDS

DEFAULT_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD
BACKEND = Path(__file__).resolve().parents[1]

AGENTMONITOR_TABLES = ["project", "session", "message", "message_part", "usage", "tool_call", "model_price", "app_setting", "scan_state"]


# ---------- 唯讀 ----------

@pytest.mark.parametrize("table", AGENTMONITOR_TABLES)
def test_read_pool_cannot_modify_any_agentmonitor_table(am_settings, table):
    pools = create_pools(am_settings)
    try:
        with pools.read.connection() as conn:
            for stmt in (f"DELETE FROM public.{table}", f"TRUNCATE public.{table} CASCADE", f"UPDATE public.{table} SET created_at = now()" if table in ("project", "session") else f"DELETE FROM public.{table} WHERE false"):
                with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
                    conn.execute(stmt)
    finally:
        pools.close()


def test_read_pool_cannot_insert_or_alter(am_settings):
    pools = create_pools(am_settings)
    try:
        with pools.read.connection() as conn:
            with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
                conn.execute("INSERT INTO public.app_setting (scope, key, value) VALUES ('global', 'admin.passwordHash', '\"x\"')")
            with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
                conn.execute("ALTER TABLE public.session ADD COLUMN hacked text")
    finally:
        pools.close()


def _count_all(settings) -> dict[str, int]:
    with psycopg.connect(settings.conninfo(), autocommit=True) as conn:
        return {t: conn.execute(sql.SQL("SELECT count(*) FROM public.{}").format(sql.Identifier(t))).fetchone()[0] for t in AGENTMONITOR_TABLES}


def test_whole_api_surface_never_changes_agentmonitor_tables(client, am_settings):
    """走完所有資料／管理／統計端點與帳號操作之後，AgentMonitor 各表筆數與 app_setting 內容完全不變。"""
    before = _count_all(am_settings)
    with psycopg.connect(am_settings.conninfo(), autocommit=True) as conn:
        settings_before = conn.execute("SELECT scope, key, value FROM public.app_setting ORDER BY 1, 2").fetchall()
    admin = new_session(client, "admin", DEFAULT_PW)
    uid = admin.post("/api/admin/users", json={"account": "qa", "password": "qa-pass"}).json()["id"]
    admin.post(f"/api/admin/users/{uid}/machines", json={"hostname": "HOST-A", "osUser": "alice"})
    admin.post("/api/auth/password", json={"currentPassword": DEFAULT_PW, "newPassword": "Changed-pass"})
    for url in ("/api/data/overview", "/api/data/stats/tokens", "/api/data/stats/projects", "/api/data/stats/skills",
                "/api/data/stats/hourly", "/api/data/sessions", "/api/data/search?q=alpha", f"/api/data/sessions/{SESSION_IDS['alice']}",
                f"/api/data/sessions/{SESSION_IDS['alice']}/outputs", "/api/admin/users", "/api/admin/known-machines", "/api/admin/stats/summary"):
        assert admin.get(url).status_code == 200, url
    admin.delete(f"/api/admin/users/{uid}")
    assert _count_all(am_settings) == before
    with psycopg.connect(am_settings.conninfo(), autocommit=True) as conn:
        assert conn.execute("SELECT scope, key, value FROM public.app_setting ORDER BY 1, 2").fetchall() == settings_before


def test_data_routers_use_read_pool_only():
    """原始碼層級的把關：查詢模組與資料路由不得使用寫入池。"""
    for rel in ("app/queries/stats.py", "app/queries/sessions.py", "app/queries/overview.py", "app/routers/data.py", "app/routers/admin_stats.py"):
        text = (BACKEND / rel).read_text(encoding="utf-8")
        # 允許解析對應時讀取 web schema（admin_stats、scoping），但查詢 AgentMonitor 資料的模組本身不碰 write pool
        if rel.startswith("app/queries/") or rel == "app/routers/data.py":
            assert "pools.write" not in text, rel


# ---------- 回應與日誌不含密碼 ----------

def test_no_response_contains_hash_or_password(client):
    admin = new_session(client, "admin", DEFAULT_PW)
    admin.post("/api/admin/users", json={"account": "qa", "password": "qa-secret-pw"})
    blobs = []
    for url in ("/api/auth/me", "/api/admin/users", "/api/admin/known-machines", "/api/admin/stats/summary", "/api/data/overview"):
        blobs.append(admin.get(url).text)
    blobs.append(login(TestClient(client.app), "admin", DEFAULT_PW).text)
    text = "\n".join(blobs)
    assert "scrypt$" not in text and "qa-secret-pw" not in text and "password_hash" not in text and "passwordHash" not in text


def test_source_tree_has_no_secrets_besides_documented_default():
    """程式、設定範例與文件中不得出現真實密碼；預設密碼常數只允許出現在 security.py 與測試。"""
    root = BACKEND.parent
    allowed_default = {BACKEND / "app" / "security.py"}
    offenders = []
    for path in list(root.rglob("*.py")) + list(root.rglob("*.md")) + list(root.rglob("*.example")) + list(root.rglob("*.ts")) + list(root.rglob("*.vue")):
        if any(part in {".venv", "node_modules", "dist", "__pycache__"} for part in path.parts):
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        if DEFAULT_PW in text and path not in allowed_default and "tests" not in path.parts:
            offenders.append(f"{path}: 預設密碼")
        if ("dev-admin" + "-change-me") in text:  # 以串接避免本檔自己命中
            offenders.append(f"{path}: 開發資料庫密碼")
        if re.search(r"^AMW_DB_PASSWORD\s*=\s*(?!change-me\s*$)\S+", text, re.MULTILINE) and path.name == ".env.example":
            offenders.append(f"{path}: .env.example 含非佔位密碼")
    assert not offenders, offenders


# ---------- 端到端流程 ----------

def _db_with_agentmonitor_hash(am_settings, hash_value: str):
    with psycopg.connect(am_settings.conninfo(), autocommit=True) as conn:
        conn.execute(
            "INSERT INTO public.app_setting (scope, key, value) VALUES ('global', 'admin.passwordHash', to_jsonb(%s::text)) "
            "ON CONFLICT (scope, key) DO UPDATE SET value = excluded.value",
            (hash_value,),
        )


def _remove_agentmonitor_hash(am_settings):
    with psycopg.connect(am_settings.conninfo(), autocommit=True) as conn:
        conn.execute("DELETE FROM public.app_setting WHERE scope = 'global' AND key = 'admin.passwordHash'")


def test_e2e_seed_from_changed_agentmonitor_password(web_settings, am_settings):
    """播種路徑 B：AgentMonitor 管理者已變更過密碼 → admin 使用該密碼（雜湊原樣複製），預設密碼不再有效。"""
    _db_with_agentmonitor_hash(am_settings, security.hash_password("Their-Own-Pass"))
    try:
        with TestClient(create_app(web_settings)) as c:
            assert login(c, "admin", DEFAULT_PW).status_code == 401
            r = login(c, "admin", "Their-Own-Pass")
            assert r.status_code == 200 and r.json()["defaultPassword"] is False
    finally:
        _remove_agentmonitor_hash(am_settings)


def test_e2e_full_story(client):
    """FR-01…FR-06：admin 登入 → 建立使用者與對應 → 使用者登入改密碼並只看自己 → 管理者看全部與全體統計 → 忘記密碼由管理者重設。"""
    # FR-01：admin 首次以（AgentMonitor 未改密碼時的）預設密碼登入，並被提示盡快變更
    admin = TestClient(client.app)
    r = login(admin, "admin", DEFAULT_PW)
    assert r.status_code == 200 and r.json()["role"] == "admin" and r.json()["defaultPassword"] is True
    assert admin.post("/api/auth/password", json={"currentPassword": DEFAULT_PW, "newPassword": "Admin-New-1"}).status_code == 200
    assert admin.get("/api/auth/me").json()["defaultPassword"] is False

    # FR-04／FR-05：建立 3 位使用者並指定（電腦, 帳號）；跨 2 台電腦、多個 Agent 來源
    ids = {}
    for acct, name in (("alice", "愛麗絲"), ("bob", "鮑伯"), ("carol", "卡蘿")):
        ids[acct] = admin.post("/api/admin/users", json={"account": acct, "displayName": name, "password": f"{acct}-init"}).json()["id"]
    for acct, host, osu in (("alice", "host-a", "ALICE"), ("bob", "HOST-A", "bob"), ("carol", "HOST-B", "carol")):
        assert admin.post(f"/api/admin/users/{ids[acct]}/machines", json={"hostname": host, "osUser": osu}).status_code == 201
    assert admin.post(f"/api/admin/users/{ids['bob']}/machines", json={"hostname": "host-b", "osUser": "CAROL"}).status_code == 409  # 同組只屬一人

    # FR-01／FR-03：使用者登入、看到所屬電腦、自行改密碼
    alice = new_session(client, "alice", "alice-init")
    assert alice.get("/api/auth/me").json()["machines"] == [{"hostname": "host-a", "osUser": "ALICE"}]
    assert alice.post("/api/auth/password", json={"currentPassword": "alice-init", "newPassword": "alice-mine"}).status_code == 200
    assert login(TestClient(client.app), "alice", "alice-init").status_code == 401

    # FR-02：一般使用者只看自己的資料
    t = alice.get("/api/data/stats/tokens", params={"range": "all"}).json()["totals"]
    assert t["total"] == EXPECTED["alice"]["total"]
    assert [s["sessionId"] for s in alice.get("/api/data/sessions", params={"range": "all"}).json()] == [SESSION_IDS["alice"]]
    assert alice.get(f"/api/data/sessions/{SESSION_IDS['bob']}").status_code == 404
    assert alice.get("/api/admin/users").status_code == 403
    assert alice.get("/api/data/stats/tokens", params={"user": ids["bob"]}).status_code == 403

    # FR-02／FR-06：管理者看到全部，並有全體統計
    assert admin.get("/api/data/stats/tokens", params={"range": "all"}).json()["totals"]["total"] == EXPECTED["all_total"]
    s = admin.get("/api/admin/stats/summary", params={"range": "all"}).json()
    by_user = {u["account"]: u["total"] for u in s["byUser"]}
    assert by_user == {"alice": 4500, "bob": 600, "carol": 6000}
    assert sum(by_user.values()) == s["tokens"]["total"] == EXPECTED["all_total"]

    # 忘記密碼：管理者重設；舊密碼與舊工作階段失效
    assert admin.post(f"/api/admin/users/{ids['alice']}/password", json={"newPassword": "alice-reset"}).status_code == 200
    assert alice.get("/api/auth/me").status_code == 401
    assert login(TestClient(client.app), "alice", "alice-mine").status_code == 401
    assert login(TestClient(client.app), "alice", "alice-reset").status_code == 200

    # 停用帳號不可登入；刪除使用者後其對應消失、AgentMonitor 資料不變
    admin.patch(f"/api/admin/users/{ids['bob']}", json={"isActive": False})
    assert login(TestClient(client.app), "bob", "bob-init").status_code == 401
    admin.delete(f"/api/admin/users/{ids['carol']}")
    after = admin.get("/api/admin/stats/summary", params={"range": "all"}).json()
    unassigned = [u for u in after["byUser"] if u["userId"] is None]
    assert unassigned and unassigned[0]["total"] == 6000  # carol 的資料仍在，只是變成「未對應」
    assert after["tokens"]["total"] == EXPECTED["all_total"]


def test_e2e_admin_cannot_be_locked_out(client):
    admin = new_session(client, "admin", DEFAULT_PW)
    me = admin.get("/api/auth/me").json()
    assert admin.delete(f"/api/admin/users/{me['id']}").status_code == 400
    assert admin.patch(f"/api/admin/users/{me['id']}", json={"isActive": False}).status_code == 400
    assert login(TestClient(client.app), "admin", DEFAULT_PW).status_code == 200


def test_web_schema_is_the_only_thing_created(am_settings, web_settings):
    """套用 migration 只在 web schema 建立物件；AgentMonitor 的資料表清單不變。"""
    with psycopg.connect(am_settings.conninfo(), autocommit=True) as conn:
        public_before = {r[0] for r in conn.execute("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")}
    migrate.apply_pending(web_settings)
    with psycopg.connect(am_settings.conninfo(), autocommit=True) as conn:
        public_after = {r[0] for r in conn.execute("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")}
    assert public_before == public_after
    assert dataclasses.replace(web_settings).web_schema.startswith("web")
