"""測試共用設定。

整合測試需要 PostgreSQL（AgentMonitor 的 pnpm db:up，127.0.0.1:5433）；連線帳密由環境變數
AMW_DB_USER／AMW_DB_PASSWORD 提供，未設定時整合測試自動略過。

為了不碰開發用資料庫的真實資料，需要 AgentMonitor 資料表與 Web 資料表的測試都使用「獨立的暫時資料庫」：
以 AgentMonitor 的 migration（001–006）建立表結構，再灌入 tests/seed.py 的假資料，測完整個刪除。
只有 test_health 的煙霧測試連真實的開發用資料庫（唯讀檢查）。
"""
from __future__ import annotations

import dataclasses
import os
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import sql

from app.config import ConfigError, Settings, load_settings
from app.main import create_app
from tests import seed as seed_data

AM_MIGRATIONS = Path(__file__).resolve().parents[3] / "agent-monitor" / "src" / "main" / "db" / "migrations"


@pytest.fixture(scope="session")
def settings() -> Settings:
    env = dict(os.environ)
    env.setdefault("AMW_SECRET_KEY", "test-secret-key-0123456789-0123456789")
    env.setdefault("AMW_COACH_SCHEDULER", "false")  # 測試不啟動背景排程；排程邏輯另以 scheduled_tick 直接測
    try:
        return load_settings(env)
    except ConfigError:
        pytest.skip("未設定 AMW_DB_USER／AMW_DB_PASSWORD，略過需要資料庫的整合測試")


@pytest.fixture(scope="session")
def am_settings(settings: Settings):
    """暫時資料庫：AgentMonitor 表結構（套用其 001–006 migration）＋假資料。"""
    if not AM_MIGRATIONS.is_dir():
        pytest.skip("找不到 AgentMonitor 的 migration 目錄，略過需要 AgentMonitor 表結構的測試")
    name = f"amw_test_{uuid.uuid4().hex[:10]}"
    admin = psycopg.connect(settings.conninfo(), autocommit=True)
    admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    s = dataclasses.replace(settings, db_name=name)
    try:
        with psycopg.connect(s.conninfo()) as conn:
            for path in sorted(AM_MIGRATIONS.glob("*.sql")):
                with conn.transaction():
                    conn.execute("SELECT set_config('agentmonitor.os_user','seed',true), set_config('agentmonitor.hostname','SEED',true)")
                    if path.name.startswith("001"):
                        conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())")
                    conn.execute(path.read_text(encoding="utf-8"))
                    conn.execute("INSERT INTO schema_migrations (version) VALUES (%s) ON CONFLICT DO NOTHING", (path.stem,))
            seed_data.seed(conn)
            conn.commit()
        yield s
    finally:
        admin.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s AND pid <> pg_backend_pid()", (name,)
        )
        admin.execute(sql.SQL("DROP DATABASE IF EXISTS {}").format(sql.Identifier(name)))
        admin.close()


@pytest.fixture()
def web_settings(am_settings: Settings):
    """暫時資料庫內的獨立 web schema，每個測試一份。"""
    s = dataclasses.replace(am_settings, web_schema=f"web_t_{uuid.uuid4().hex[:10]}")
    yield s
    with psycopg.connect(s.conninfo(), autocommit=True) as conn:
        conn.execute(sql.SQL("DROP SCHEMA IF EXISTS {} CASCADE").format(sql.Identifier(s.web_schema)))


@pytest.fixture()
def client(web_settings: Settings):
    """啟動完整應用程式（含 migration 與 admin 播種）。"""
    with TestClient(create_app(web_settings)) as c:
        c.settings = web_settings  # type: ignore[attr-defined]
        yield c


def insert_user(client: TestClient, account: str, password: str, role: str = "user", active: bool = True) -> int:
    from app import security

    with client.app.state.pools.write.connection() as conn:
        return conn.execute(
            "INSERT INTO app_user (account, display_name, password_hash, role, is_active) "
            "VALUES (%s, %s, %s, %s, %s) RETURNING id",
            (account, account, security.hash_password(password), role, active),
        ).fetchone()[0]


def add_machine(client: TestClient, user_id: int, hostname: str, os_user: str) -> None:
    with client.app.state.pools.write.connection() as conn:
        conn.execute("INSERT INTO user_machine (user_id, hostname, os_user) VALUES (%s,%s,%s)", (user_id, hostname, os_user))


def login(client: TestClient, account: str, password: str):
    return client.post("/api/auth/login", json={"account": account, "password": password})


def new_session(client: TestClient, account: str, password: str) -> TestClient:
    """另開一個獨立 cookie 的用戶端並登入。"""
    c = TestClient(client.app)
    r = login(c, account, password)
    assert r.status_code == 200, r.text
    return c


@pytest.fixture()
def insert_public_session(client):
    """在暫時資料庫的 public 內補 session（模擬同一人另一台電腦的資料）。
    暫時資料庫是整個測試 session 共用的，其他測試依賴 seed 的精確數字，所以測完一定要清掉自己插入的列。"""
    created: list[tuple[str, int]] = []  # (session_id, project_id)

    def _insert(host, osu, source="claude-code", n_user=1, n_asst=1, with_text=False, first_ts=None):
        sid = f"S-{uuid.uuid4().hex[:8]}"
        now = first_ts or datetime.now(timezone.utc)
        with psycopg.connect(client.settings.conninfo()) as conn:
            pid = conn.execute(
                "INSERT INTO public.project (folder_key, display_path, source, os_user, hostname) VALUES (%s,%s,%s,%s,%s) RETURNING id",
                (f"p-{sid}", "/x", source, osu, host),
            ).fetchone()[0]
            conn.execute(
                "INSERT INTO public.session (session_id, project_id, title, first_ts, last_ts, source, os_user, hostname) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                (sid, pid, "t", now, now, source, osu, host),
            )
            for role, n, tag in (("user", n_user, "u"), ("assistant", n_asst, "a")):
                for i in range(n):
                    mid = conn.execute(
                        "INSERT INTO public.message (session_id, external_id, role, ts, source) VALUES (%s,%s,%s,%s,%s) RETURNING id",
                        (sid, f"{tag}{i}", role, now, source),
                    ).fetchone()[0]
                    if with_text:
                        conn.execute(
                            "INSERT INTO public.message_part (message_id, line_uuid, content) VALUES (%s,%s,%s)",
                            (mid, f"{tag}{i}-p", f"測試文字 {role} {i}"),
                        )
            conn.commit()
        created.append((sid, pid))
        return sid

    yield _insert
    with psycopg.connect(client.settings.conninfo()) as conn:
        for sid, pid in created:
            conn.execute("DELETE FROM public.message WHERE session_id = %s", (sid,))
            conn.execute("DELETE FROM public.session WHERE session_id = %s", (sid,))
            conn.execute("DELETE FROM public.project WHERE id = %s", (pid,))
        conn.commit()


@pytest.fixture()
def rich_session(client):
    """建立內容明確的 session（含文字與工具），測完清除。回傳 builder。"""
    created: list[tuple[str, int]] = []

    def build(host, osu, msgs, tools=(), source="claude-code", at=None):
        """msgs: (role, text, {model, skill, command, sidechain})；tools: (msg_index(1-based), name, file_path, skill_name)"""
        sid = f"S-{uuid.uuid4().hex[:8]}"
        now = at or datetime.now(timezone.utc)
        mids: list[int] = []
        with psycopg.connect(client.settings.conninfo()) as conn:
            pid = conn.execute(
                "INSERT INTO public.project (folder_key, display_path, source, os_user, hostname) VALUES (%s,'/x',%s,%s,%s) RETURNING id",
                (f"p-{sid}", source, osu, host),
            ).fetchone()[0]
            conn.execute(
                "INSERT INTO public.session (session_id, project_id, title, first_ts, last_ts, source, os_user, hostname) VALUES (%s,%s,'t',%s,%s,%s,%s,%s)",
                (sid, pid, now, now, source, osu, host),
            )
            for i, m in enumerate(msgs):
                role, text = m[0], m[1]
                kw = m[2] if len(m) > 2 else {}
                mid = conn.execute(
                    "INSERT INTO public.message (session_id, external_id, role, ts, model, skill, command, sidechain, source) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id",
                    (sid, f"e{i}", role, now + timedelta(seconds=i), kw.get("model"), kw.get("skill"), kw.get("command"), kw.get("sidechain", False), source),
                ).fetchone()[0]
                mids.append(mid)
                if text:
                    conn.execute("INSERT INTO public.message_part (message_id, line_uuid, content) VALUES (%s,%s,%s)", (mid, f"p{i}", text))
            for j, (mi, name, fp, sk) in enumerate(tools):
                conn.execute(
                    "INSERT INTO public.tool_call (tool_use_id, message_id, name, file_path, skill_name) VALUES (%s,%s,%s,%s,%s)",
                    (f"{sid}-t{j}", mids[mi - 1], name, fp, sk),
                )
            conn.commit()
        created.append((sid, pid))
        return sid

    yield build
    with psycopg.connect(client.settings.conninfo()) as conn:
        for sid, pid in created:
            conn.execute("DELETE FROM public.message WHERE session_id = %s", (sid,))
            conn.execute("DELETE FROM public.session WHERE session_id = %s", (sid,))
            conn.execute("DELETE FROM public.project WHERE id = %s", (pid,))
        conn.commit()
