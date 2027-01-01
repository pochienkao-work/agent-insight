"""Antigravity 來源、子 Agent、指令時間軸、單價對應與保存期限（plan antigravity-source-20261203）。全為假資料。"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg
import pytest
from psycopg import sql

from app import pricing, security
from app.db import create_pools
from tests.conftest import add_machine, insert_user, new_session

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD
APP = Path(__file__).resolve().parent.parent / "app"
GRANTS = Path(__file__).resolve().parents[2] / "db" / "grant-antigravity-detail.sql"
HOST, OSU = "HOST-AG", "dana"
CODE, PUBLIC = "ag-code-name", "ag-public-model"


@pytest.fixture()
def admin(client):
    return new_session(client, "admin", ADMIN_PW)


@pytest.fixture()
def data(client):
    """一個主對話（含指令）與一個子 Agent 對話；模型沒有本身單價。測完清除（暫時資料庫為整個測試共用）。"""
    uid = insert_user(client, "dana", "dana-pw-123")
    add_machine(client, uid, HOST, OSU)
    insert_user(client, "erin", "erin-pw-123")
    tag = uuid.uuid4().hex[:6]
    main, kid = f"AG-main-{tag}", f"AG-kid-{tag}"
    now = datetime.now(timezone.utc) - timedelta(minutes=5)
    with psycopg.connect(client.settings.conninfo()) as conn:
        pid = conn.execute("INSERT INTO public.project (folder_key, source, os_user, hostname) VALUES (%s,'antigravity',%s,%s) RETURNING id",
                           (f"ag-{tag}", OSU, HOST)).fetchone()[0]
        for sid, parent in ((main, None), (kid, main)):
            conn.execute(
                "INSERT INTO public.session (session_id, project_id, first_ts, last_ts, source, os_user, hostname, parent_session_id, is_subagent, agent_name) "
                "VALUES (%s,%s,%s,%s,'antigravity',%s,%s,%s,%s,%s)",
                (sid, pid, now, now, OSU, HOST, parent, parent is not None, "research" if parent else None))
            for i, role in enumerate(("user", "assistant")):
                mid = conn.execute(
                    "INSERT INTO public.message (session_id, external_id, role, ts, model, sidechain, source) VALUES (%s,%s,%s,%s,%s,%s,'antigravity') RETURNING id",
                    (sid, f"step-{i}", role, now + timedelta(seconds=i), CODE if role == "assistant" else None, parent is not None)).fetchone()[0]
                conn.execute("INSERT INTO public.message_part (message_id, line_uuid, content) VALUES (%s,%s,'文字')", (mid, f"{i}"))
                if role == "assistant":
                    conn.execute("INSERT INTO public.usage (message_id, input_tokens) VALUES (%s, 1000000)", (mid,))
                    conn.execute("INSERT INTO public.tool_call (tool_use_id, message_id, name, skill_name, input_text) VALUES (%s,%s,'run_command',%s,'pytest -q')",
                                 (f"{sid}:0", mid, "kid-skill" if parent else None))
        conn.execute("INSERT INTO public.model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from) "
                     "VALUES (%s,2,0,0,0,'1970-01-01') ON CONFLICT DO NOTHING", (PUBLIC,))
        conn.commit()
    yield {"user": uid, "main": main, "kid": kid}
    with psycopg.connect(client.settings.conninfo()) as conn:
        conn.execute("DELETE FROM public.message WHERE session_id = ANY(%s)", ([main, kid],))
        conn.execute("DELETE FROM public.session WHERE session_id = ANY(%s)", ([main, kid],))
        conn.execute("DELETE FROM public.project WHERE id = %s", (pid,))
        conn.execute("DELETE FROM public.model_alias WHERE model = %s", (CODE,))
        conn.execute("DELETE FROM public.model_price WHERE model = ANY(%s)", ([PUBLIC, "ag-new-model"],))
        conn.execute("UPDATE public.retention_setting SET detail_days = 180, updated_by = NULL")
        conn.commit()


def _audit(client, action):
    with client.app.state.pools.write.connection() as conn:
        return conn.execute("SELECT actor_account, subject_user_id, detail FROM coach_access_log WHERE action = %s ORDER BY id", (action,)).fetchall()


def test_stats_separate_estimate_and_exclude_subagent_prompts(client, data):
    me = new_session(client, "dana", "dana-pw-123")
    before = me.get("/api/data/stats/tokens", params={"range": "all"}).json()
    src = before["bySource"][0]
    assert (src["source"], src["prompts"], src["sessions"], src["messages"]) == ("antigravity", 1, 2, 2)
    assert src["unpricedMessages"] == 2 and src["estimatedMessages"] == 0
    admin = new_session(client, "admin", ADMIN_PW)
    assert admin.post("/api/admin/pricing/aliases", json={"model": CODE, "pricedAs": PUBLIC}).status_code == 200
    totals = me.get("/api/data/stats/tokens", params={"range": "all"}).json()["totals"]
    assert totals["costUsd"] == 0 and totals["costAvailable"] is False and totals["costIncomplete"] is True
    assert totals["estimatedCostUsd"] == 4 and totals["estimatedMessages"] == 2 and totals["unpricedMessages"] == 0
    hourly = me.get("/api/data/stats/hourly", params={"range": "all"}).json()
    assert sum(x["prompts"] for x in hourly["series"]) == 1


def test_session_detail_timeline_links_scope_and_audit(client, data, admin):
    me = new_session(client, "dana", "dana-pw-123")
    main = me.get(f"/api/data/sessions/{data['main']}").json()
    assert main["messages"][1]["toolCalls"][0]["input"] == "pytest -q"
    assert [c["sessionId"] for c in main["children"]] == [data["kid"]] and main["parent"] is None
    kid = me.get(f"/api/data/sessions/{data['kid']}").json()
    assert kid["session"]["isSubagent"] is True and kid["parent"]["sessionId"] == data["main"]
    other = new_session(client, "erin", "erin-pw-123")
    assert other.get(f"/api/data/sessions/{data['main']}").status_code == 404
    assert _audit(client, "session_detail_view") == []  # 本人檢視不記
    assert admin.get(f"/api/data/sessions/{data['main']}").status_code == 200
    assert _audit(client, "session_detail_view") == [("admin", data["user"], {"sessionId": data["main"]})]
    with psycopg.connect(client.settings.conninfo()) as conn:
        conn.execute("UPDATE public.message SET ts = now() - interval '200 days' WHERE session_id = %s", (data["main"],))
        conn.commit()
    expired = me.get(f"/api/data/sessions/{data['main']}").json()
    assert expired["messages"][1]["toolCalls"][0]["input"] is None


def test_pricing_admin_only_versions_retention_and_purge(client, data, admin):
    me = new_session(client, "dana", "dana-pw-123")
    assert me.get("/api/admin/pricing").status_code == 403
    assert me.put("/api/admin/pricing/retention", json={"detailDays": 1}).status_code == 403
    view = admin.get("/api/admin/pricing").json()
    assert view["writable"] is True and view["retention"]["detailDays"] == 180
    price = {"model": "ag-new-model", "inputPerMtok": 1, "outputPerMtok": 2, "cacheWritePerMtok": 0, "cacheReadPerMtok": 0}
    assert admin.post("/api/admin/pricing/prices", json=price).json()["created"] is True
    assert admin.post("/api/admin/pricing/prices", json=price).json()["created"] is False
    assert admin.post("/api/admin/pricing/prices", json={**price, "inputPerMtok": 3}).json()["created"] is True
    assert admin.post("/api/admin/pricing/prices", json={**price, "inputPerMtok": -1}).status_code == 422
    assert admin.post("/api/admin/pricing/aliases", json={"model": "ag-new-model", "pricedAs": PUBLIC}).status_code == 400
    assert admin.post("/api/admin/pricing/aliases", json={"model": CODE, "pricedAs": "no-such"}).status_code == 400
    assert admin.post("/api/admin/pricing/aliases", json={"model": CODE, "pricedAs": PUBLIC}).status_code == 200
    assert admin.post("/api/admin/pricing/aliases", json={"model": CODE, "pricedAs": None}).status_code == 200
    models = {m["model"]: m for m in admin.get("/api/admin/pricing").json()["models"]}
    assert len(models["ag-new-model"]["history"]) == 2
    assert models[CODE]["pricedAs"] is None and len(models[CODE]["aliasHistory"]) == 2
    with psycopg.connect(client.settings.conninfo()) as conn:
        conn.execute("UPDATE public.message SET ts = now() - interval '10 days' WHERE session_id = %s", (data["kid"],))
        conn.commit()
    assert admin.put("/api/admin/pricing/retention", json={"detailDays": 7}).status_code == 200
    assert pricing.purge_expired(client.app.state.pools) >= 1
    with psycopg.connect(client.settings.conninfo()) as conn:
        left = conn.execute("SELECT t.input_text FROM public.tool_call t JOIN public.message m ON m.id = t.message_id WHERE m.session_id = %s", (data["kid"],)).fetchall()
    assert left == [(None,)]
    assert len(_audit(client, "detail_retention_set")) == 1 and len(_audit(client, "pricing_price_add")) == 2


def test_subagent_sessions_are_not_coaching_tasks(client, data, admin):
    now = datetime.now(timezone.utc)
    body = {"periodFrom": (now - timedelta(days=1)).isoformat(), "periodTo": (now + timedelta(days=1)).isoformat()}
    run = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json=body).json()
    assert run["status"] == "succeeded"
    with client.app.state.pools.write.connection() as conn:
        tasks = {r[0] for r in conn.execute("SELECT session_id FROM coach_task WHERE run_id = %s AND source = 'antigravity'", (run["id"],))}
        skills = conn.execute("SELECT count(*) FROM coach_skill_stat WHERE run_id = %s AND skill_name = 'kid-skill'", (run["id"],)).fetchone()[0]
    assert tasks == {data["main"]} and skills == 0
    assert run["stats"]["excludedNoUserText"] == 0 or data["kid"] not in tasks


def test_command_text_never_enters_coaching_inputs():
    for path in (APP / "coach").rglob("*.py"):
        assert "input_text" not in path.read_text(encoding="utf-8"), path.name


def test_least_privilege_role_can_only_do_the_allowed_writes(client, data, web_settings):
    """以手動授權腳本授權的低權限角色：能新增版本、調整期限、執行清除，不能改刪單價或讀寫指令欄位以外的資料。"""
    role, password = f"amw_lp_{uuid.uuid4().hex[:8]}", "test-only-password"
    admin_conn = psycopg.connect(web_settings.conninfo(), autocommit=True)
    try:
        try:
            admin_conn.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(sql.Identifier(role), sql.Literal(password)))
        except psycopg.errors.InsufficientPrivilege:
            pytest.skip("測試帳號沒有建立角色的權限")
        ident = sql.Identifier(role).as_string(admin_conn)
        admin_conn.execute(f"GRANT USAGE ON SCHEMA public TO {ident}")
        admin_conn.execute(f"GRANT SELECT ON public.model_price, public.message, public.tool_call TO {ident}")
        statements = [ln for ln in GRANTS.read_text(encoding="utf-8").splitlines() if ln.startswith("SELECT format(")]
        assert len(statements) == 5
        for ln in statements:
            template = ln.split("format('", 1)[1].split("', :'app_user')", 1)[0]
            admin_conn.execute(template.replace("%I", ident))
        import dataclasses

        pools = create_pools(dataclasses.replace(web_settings, db_user=role, db_password=password))
        try:
            values = dict.fromkeys(pricing.PRICE_FIELDS, 9.0)
            assert pricing.add_price(pools, "ag-new-model", values)["created"] is True
            assert pricing.set_alias(pools, CODE, PUBLIC, "t")["created"] is True
            assert pricing.set_retention(pools, 30, "t") == 180
            assert pricing.purge_expired(pools) == 0
            for forbidden in ("DELETE FROM public.model_price", "UPDATE public.model_price SET input_per_mtok = 0",
                              "UPDATE public.tool_call SET input_text = 'x'", "DELETE FROM public.model_alias"):
                with pytest.raises(psycopg.errors.InsufficientPrivilege), pools.write.connection() as conn:
                    conn.execute(forbidden)
        finally:
            pools.close()
    finally:
        if admin_conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)).fetchone():
            admin_conn.execute(f'DROP OWNED BY "{role}"')
            admin_conn.execute(f'DROP ROLE "{role}"')
        admin_conn.close()
