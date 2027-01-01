"""以 amw_ingest 帳號對開發用 PostgreSQL 執行的整合測試（全部假資料）。由 tests/run.sh 啟動。"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import db  # noqa: E402
from app.auth import TokenStore  # noqa: E402
from app.main import create_app  # noqa: E402

PORT = os.environ.get("INGEST_TEST_PORT")
if not PORT:
    pytest.skip("請以 tests/run.sh 執行（需要開發用 PostgreSQL）", allow_module_level=True)

INGEST = f"host=127.0.0.1 port={PORT} dbname=agent_monitor user=amw_ingest password={os.environ['AMW_INGEST_DB_PASSWORD']}"
ADMIN = f"host=127.0.0.1 port={PORT} dbname=agent_monitor user=postgres password={os.environ['INGEST_TEST_ADMIN_PASSWORD']}"
NOW = datetime.now(timezone.utc).replace(microsecond=0)


def admin(sql: str, params=None):
    with psycopg.connect(ADMIN, autocommit=True) as conn:
        cur = conn.execute(sql, params)
        return cur.fetchall() if cur.description else None


@pytest.fixture()
def client(tmp_path):
    admin("TRUNCATE public.project, public.session, public.message, public.message_part, public.usage, public.tool_call CASCADE")
    entry = lambda token, host, user, **kw: {"sha256": hashlib.sha256(token.encode()).hexdigest(), "hostname": host, "osUser": user, **kw}
    path = tmp_path / "tokens.json"
    path.write_text(json.dumps({"tokens": [
        entry("tok-a", "PC-A", "alice"),
        entry("tok-b", "PC-B", "bob"),
        entry("tok-old", "PC-A", "alice", expiresAt="2000-01-01T00:00:00+00:00"),
    ]}), encoding="utf-8")
    with TestClient(create_app(INGEST, TokenStore(path))) as c:
        c.tokens_path = path
        yield c


def auth(token="tok-a"):
    return {"Authorization": f"Bearer {token}"}


def batch(host="PC-A", user="alice", session="s1", ts=NOW):
    return {
        "schemaVersion": 1, "hostname": host, "osUser": user,
        "projects": [{"source": "claude-code", "folderKey": "demo", "displayPath": "C:\\demo"}],
        "sessions": [{"sessionId": session, "source": "claude-code", "folderKey": "demo", "title": "示範", "titleOrigin": "ai",
                      "firstTs": ts.isoformat(), "lastTs": ts.isoformat(), "isSubagent": False, "parentSessionId": None, "agentName": None}],
        "messages": [{
            "sessionId": session, "externalId": "m1", "role": "assistant", "ts": ts.isoformat(), "model": "demo", "skill": None,
            "requestId": None, "command": None, "sidechain": False, "source": "claude-code",
            "usage": {"input": 10, "output": 5, "cacheCreation": 0, "cacheRead": 0},
            "parts": [{"lineUuid": "u1", "content": "回覆\x00內容"}],
            "toolCalls": [{"toolUseId": f"t-{session}", "name": "Bash", "filePath": None, "skillName": None, "actionKind": "test", "inputText": "pytest"}],
        }],
    }


def counts():
    return admin("SELECT (SELECT count(*) FROM public.project), (SELECT count(*) FROM public.session), (SELECT count(*) FROM public.message), "
                 "(SELECT count(*) FROM public.message_part), (SELECT count(*) FROM public.usage), (SELECT count(*) FROM public.tool_call)")[0]


def test_api_responses_are_not_cacheable(client):
    for r in (client.get("/api/ingest/health"), client.get("/api/ingest/pricing", headers=auth()),
              client.post("/api/ingest/batch", json=batch(), headers=auth()), client.get("/api/ingest/pricing")):
        assert r.headers["cache-control"] == "no-store"


def test_tool_call_conflict_is_rejected_even_if_precheck_misses(client, monkeypatch):
    """模擬預檢之後他人才寫入同一 tool_use_id：寫入後的核對必須擋下並整批回滾。"""
    assert client.post("/api/ingest/batch", json=batch(), headers=auth()).status_code == 200
    before = counts()
    monkeypatch.setattr(db, "_ownership", lambda *a: None)
    body = batch("PC-B", "bob", session="s2")
    body["messages"][0]["toolCalls"][0]["toolUseId"] = "t-s1"
    assert client.post("/api/ingest/batch", json=body, headers=auth("tok-b")).status_code == 409
    assert counts() == before


def test_token_store_reload_is_thread_safe(tmp_path):
    path = tmp_path / "tokens.json"
    entry = {"sha256": hashlib.sha256(b"tok").hexdigest(), "hostname": "PC-A", "osUser": "alice"}
    write = lambda n: path.write_text(json.dumps({"tokens": [entry] * n}), encoding="utf-8")
    write(1)
    store = TokenStore(path)
    with ThreadPoolExecutor(8) as pool:
        def check(i):
            if i % 50 == 0:
                os.utime(path, ns=(i + 1, i + 1))  # 觸發重讀
            return store.verify("tok") is not None
        assert all(pool.map(check, range(2000)))


def test_health_needs_no_token(client):
    assert client.get("/api/ingest/health").json() == {"status": "ok"}


@pytest.mark.parametrize("headers", [{}, auth("nope"), auth("tok-old"), {"Authorization": "Basic tok-a"}])
def test_invalid_or_expired_token_is_401(client, headers):
    assert client.get("/api/ingest/pricing", headers=headers).status_code == 401
    assert client.post("/api/ingest/batch", json=batch(), headers=headers).status_code == 401
    assert counts() == (0, 0, 0, 0, 0, 0)


def test_revocation_applies_without_restart(client):
    assert client.get("/api/ingest/pricing", headers=auth()).status_code == 200
    client.tokens_path.write_text('{"tokens": []}', encoding="utf-8")
    assert client.get("/api/ingest/pricing", headers=auth()).status_code == 401


def test_write_and_resend_are_idempotent(client):
    for _ in range(3):
        assert client.post("/api/ingest/batch", json=batch(), headers=auth()).status_code == 200
    assert counts() == (1, 1, 1, 1, 1, 1)
    assert admin("SELECT os_user, hostname FROM public.session") == [("alice", "PC-A")]
    assert admin("SELECT content FROM public.message_part") == [("回覆內容",)]
    assert admin("SELECT input_text FROM public.tool_call") == [("pytest",)]


def test_identity_must_match_token(client):
    assert client.post("/api/ingest/batch", json=batch("PC-B", "bob"), headers=auth()).status_code == 403
    assert counts() == (0, 0, 0, 0, 0, 0)


def test_cannot_touch_another_users_rows(client):
    assert client.post("/api/ingest/batch", json=batch(), headers=auth()).status_code == 200
    before = counts()
    same_session = batch("PC-B", "bob")
    same_tool = batch("PC-B", "bob", session="s2")
    same_tool["messages"][0]["toolCalls"][0]["toolUseId"] = "t-s1"
    for body in (same_session, same_tool):
        assert client.post("/api/ingest/batch", json=body, headers=auth("tok-b")).status_code == 409
    assert counts() == before


@pytest.mark.parametrize("path,key", [
    (("messages", 0), "thinking"),
    (("messages", 0, "toolCalls", 0), "result"),
    (("messages", 0, "toolCalls", 0), "toolResult"),
    (("sessions", 0), "category"),
    ((), "thinking"),
])
def test_local_only_fields_are_rejected(client, path, key):
    body = batch()
    target = body
    for p in path:
        target = target[p]
    target[key] = "secret-content"
    r = client.post("/api/ingest/batch", json=body, headers=auth())
    assert r.status_code == 422
    assert "secret-content" not in r.text
    assert counts() == (0, 0, 0, 0, 0, 0)


def test_limits_and_references(client):
    long_input = batch()
    long_input["messages"][0]["toolCalls"][0]["inputText"] = "x" * 2001
    orphan = batch()
    orphan["sessions"] = []
    many = batch()
    many["messages"] = [copy.deepcopy(many["messages"][0]) for _ in range(501)]
    post = lambda **kw: client.post("/api/ingest/batch", headers=auth(), **kw).status_code
    assert post(json=long_input) == 422
    assert post(json=orphan) == 422
    assert post(json=many) == 413
    assert post(content=b"x" * (10 * 1024 * 1024 + 1)) == 413
    assert post(content=b"{") == 422
    assert counts() == (0, 0, 0, 0, 0, 0)


def test_expired_tool_input_is_not_written_back(client):
    old = batch(ts=NOW - timedelta(days=181))
    assert client.post("/api/ingest/batch", json=old, headers=auth()).status_code == 200
    assert admin("SELECT input_text, action_kind FROM public.tool_call") == [(None, "test")]


def test_merge_keeps_first_values_and_custom_title(client):
    post = lambda body: client.post("/api/ingest/batch", json=body, headers=auth()).status_code
    first = batch()
    first["sessions"][0].update(title="自訂", titleOrigin="custom")
    assert post(first) == 200
    second = batch()
    second["messages"][0].update(model="other", usage={"input": 999, "output": 999, "cacheCreation": 0, "cacheRead": 0})
    second["sessions"][0].update(isSubagent=True, parentSessionId="p", agentName="helper")
    assert post(second) == 200
    assert admin("SELECT title, is_subagent, parent_session_id FROM public.session") == [("自訂", True, "p")]
    assert admin("SELECT model, sidechain FROM public.message") == [("demo", True)]
    assert admin("SELECT input_tokens FROM public.usage") == [(10,)]


def test_pricing_is_read_only_snapshot(client):
    r = client.get("/api/ingest/pricing", headers=auth()).json()
    assert r["retention"] == {"detailDays": 180}
    assert r["prices"] and {"model", "inputPerMtok", "currency", "effectiveFrom"} <= r["prices"][0].keys()
    assert r["version"] == client.get("/api/ingest/pricing", headers=auth()).json()["version"]


@pytest.mark.parametrize("sql", [
    "DELETE FROM public.message",
    "TRUNCATE public.session",
    "DROP TABLE public.usage",
    "CREATE TABLE public.x (a int)",
    "SELECT * FROM web.secret",
    "UPDATE public.model_price SET input_per_mtok = 0",
    "UPDATE public.retention_setting SET detail_days = 3650",
    "UPDATE public.message_part SET content = ''",
    "SELECT public.purge_tool_call_detail()",
    "CREATE SCHEMA x",
])
def test_role_is_least_privilege(sql):
    with psycopg.connect(INGEST) as conn, pytest.raises(psycopg.errors.InsufficientPrivilege):
        conn.execute(sql)
