"""資料查詢 API 的範圍與口徑測試（假資料見 tests/seed.py）。重點：使用者 A 絕不會看到使用者 B 的資料。"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from tests.conftest import add_machine, insert_user, login, new_session
from tests.seed import EXPECTED, SESSION_IDS

ADMIN_PW = "#6225"  # AgentMonitor 預設管理者密碼（admin 播種的初始值）


@pytest.fixture()
def world(client):
    """alice（對應 host-a/ALICE，刻意大小寫不同）、bob、carol（對應 HOST-B/carol，涵蓋 Claude 與 Gemini）、
    dave（沒有任何對應）、erin（對應到一台不存在的電腦）。"""
    ids = {}
    for acct in ("alice", "bob", "carol", "dave", "erin"):
        ids[acct] = insert_user(client, acct, f"{acct}-pw")
    add_machine(client, ids["alice"], "host-a", "ALICE")
    add_machine(client, ids["bob"], "HOST-A", "bob")
    add_machine(client, ids["carol"], "HOST-B", "carol")
    add_machine(client, ids["erin"], "NO-SUCH-PC", "nobody")
    users = {a: new_session(client, a, f"{a}-pw") for a in ids}
    users["admin"] = new_session(client, "admin", ADMIN_PW)
    return type("World", (), {"ids": ids, "c": users, "app": client})


def totals(c, **params):
    r = c.get("/api/data/stats/tokens", params={"range": "all", **params})
    assert r.status_code == 200, r.text
    return r.json()["totals"]


# ---- 一般使用者只看自己 ----

def test_user_sees_only_own_tokens_and_cost(world):
    assert totals(world.c["alice"])["total"] == EXPECTED["alice"]["total"]
    assert totals(world.c["alice"])["costUsd"] == pytest.approx(EXPECTED["alice"]["cost"])
    assert totals(world.c["alice"])["messages"] == EXPECTED["alice"]["responses"]
    assert totals(world.c["bob"])["total"] == EXPECTED["bob"]["total"]
    assert totals(world.c["bob"])["costUsd"] == pytest.approx(EXPECTED["bob"]["cost"])
    # carol 的對應涵蓋同一電腦帳號的 Claude 與 Gemini 兩個來源
    t = totals(world.c["carol"])
    assert t["total"] == EXPECTED["carol_claude"]["total"] and t["messages"] == 2
    assert t["costIncomplete"] is True  # Gemini 沒有 token 用量 → 費用不完整


def test_user_without_mapping_sees_nothing_not_everything(world):
    for who in ("dave", "erin"):
        c = world.c[who]
        assert totals(c)["total"] == 0 and totals(c)["messages"] == 0
        assert c.get("/api/data/sessions", params={"range": "all"}).json() == []
        assert c.get("/api/data/search", params={"q": ""}).json() == {"total": 0, "hits": []}
        assert c.get("/api/data/stats/projects", params={"range": "all"}).json() == []
        ov = c.get("/api/data/overview").json()
        assert ov["tokens"]["total"] == 0 and ov["recentSessions"] == [] and ov["topProjects"] == []


def test_sessions_only_own(world):
    alice = world.c["alice"].get("/api/data/sessions", params={"range": "all"}).json()
    assert [s["sessionId"] for s in alice] == [SESSION_IDS["alice"]]
    assert alice[0]["tokens"] == 4500 and alice[0]["changedFiles"] == 1 and alice[0]["messages"] == 4
    carol = world.c["carol"].get("/api/data/sessions", params={"range": "all"}).json()
    assert {s["sessionId"] for s in carol} == {SESSION_IDS["carol"], SESSION_IDS["carol_gemini"]}


def test_cannot_open_other_users_session_detail_or_outputs(world):
    for url in ("/api/data/sessions/{}", "/api/data/sessions/{}/outputs"):
        assert world.c["bob"].get(url.format(SESSION_IDS["alice"])).status_code == 404
        assert world.c["dave"].get(url.format(SESSION_IDS["alice"])).status_code == 404
        assert world.c["alice"].get(url.format(SESSION_IDS["alice"])).status_code == 200
        assert world.c["alice"].get(url.format("NO-SUCH")).status_code == 404  # 與「不在範圍」無從區分


def test_search_never_leaks_other_users_text(world):
    hits = world.c["alice"].get("/api/data/search", params={"q": "alpha"}).json()
    assert hits["total"] == 2  # alice 自己的提問與回覆；carol 的 "carol question alpha" 不可出現
    assert all(h["osUser"].lower() == "alice" for h in hits["hits"])
    assert world.c["alice"].get("/api/data/search", params={"q": "祕密"}).json()["total"] == 0  # bob 的內容
    assert world.c["bob"].get("/api/data/search", params={"q": "祕密"}).json()["total"] == 1
    assert world.c["carol"].get("/api/data/search", params={"q": "alpha"}).json()["total"] == 1


def test_detail_content_and_outputs_for_owner(world):
    d = world.c["alice"].get(f"/api/data/sessions/{SESSION_IDS['alice']}").json()
    assert [m["role"] for m in d["messages"]] == ["user", "assistant", "user", "assistant"]
    assert d["messages"][1]["skill"] == "brainstorm" and "alpha" in d["messages"][1]["text"]
    assert d["messages"][2]["command"] == "brainstorm"
    out = world.c["alice"].get(f"/api/data/sessions/{SESSION_IDS['alice']}/outputs").json()
    assert [f["filePath"] for f in out["files"]] == ["/work/alice/a.py"] and out["files"][0]["tools"] == ["Edit"]


def test_projects_skills_hourly_scoped(world):
    c = world.c["alice"]
    projects = c.get("/api/data/stats/projects", params={"range": "all"}).json()
    assert [p["folderKey"] for p in projects] == ["alice-proj"] and projects[0]["total"] == 4500
    skills = c.get("/api/data/stats/skills", params={"range": "all"}).json()
    by_skill = {r["skill"]: r for r in skills["rows"]}
    assert by_skill["brainstorm"]["share"] == pytest.approx(0.5) and by_skill[None]["share"] == pytest.approx(0.5)
    assert skills["invocations"] == [{"skill": "brainstorm", "slashCommands": 1, "toolCalls": 1}]
    assert {t["name"] for t in skills["tools"]} == {"Edit", "Skill"}
    hourly = c.get("/api/data/stats/hourly", params={"range": "all"}).json()
    assert sum(p["messages"] for p in hourly["series"]) == 2 and sum(p["prompts"] for p in hourly["series"]) == 2
    assert sum(p["tokens"] for p in hourly["series"]) == 4500
    assert sum(h["messages"] for h in hourly["heatmap"]) == 2 and hourly["timezone"] == "Asia/Taipei"


def test_source_filter_only_narrows(world):
    assert totals(world.c["carol"], source="gemini")["total"] == 0
    assert totals(world.c["carol"], source="claude-code")["total"] == 6000
    assert totals(world.c["alice"], source="codex")["total"] == 0  # alice 沒有 codex；不會因篩選而看到 bob
    assert totals(world.c["alice"], source="all")["total"] == 4500


def test_user_cannot_widen_or_switch_scope(world):
    c = world.c["alice"]
    for params in ({"user": world.ids["bob"]}, {"hostname": "HOST-B"}, {"osUser": "bob"}, {"user": world.ids["alice"]}):
        for url in ("/api/data/stats/tokens", "/api/data/sessions", "/api/data/overview", "/api/data/search"):
            assert c.get(url, params=params).status_code == 403, (url, params)


def test_mapping_change_takes_effect_immediately(world):
    c = world.c["dave"]
    assert totals(c)["total"] == 0
    with world.app.app.state.pools.write.connection() as conn:  # (電腦, 帳號) 全域唯一：先從 carol 移除
        conn.execute("DELETE FROM user_machine WHERE user_id = %s", (world.ids["carol"],))
    add_machine(world.app, world.ids["dave"], "host-b", "CAROL")  # 大小寫不同也能對上
    assert totals(c)["total"] == 6000
    assert totals(world.c["carol"])["total"] == 0


def test_mapping_removed_means_no_access(world):
    with world.app.app.state.pools.write.connection() as conn:
        conn.execute("DELETE FROM user_machine WHERE user_id = %s", (world.ids["alice"],))
    assert totals(world.c["alice"])["total"] == 0
    assert world.c["alice"].get(f"/api/data/sessions/{SESSION_IDS['alice']}").status_code == 404


# ---- 管理者看全部，可縮小 ----

def test_admin_sees_all_and_can_narrow(world):
    a = world.c["admin"]
    all_t = totals(a)
    assert all_t["total"] == EXPECTED["all_total"] and all_t["costUsd"] == pytest.approx(EXPECTED["all_cost"])
    assert totals(a, user=world.ids["alice"])["total"] == 4500
    assert totals(a, user=world.ids["carol"])["total"] == 6000
    assert totals(a, user=world.ids["dave"])["total"] == 0  # 沒有對應的使用者 → 空，不退化成全部
    assert totals(a, hostname="host-b")["total"] == 6000
    assert totals(a, hostname="HOST-A")["total"] == 5100
    assert totals(a, osUser="BOB")["total"] == 600
    assert totals(a, hostname="host-a", osUser="alice")["total"] == 4500
    assert totals(a, source="codex")["total"] == 600
    assert totals(a, user=world.ids["alice"], hostname="HOST-B")["total"] == 0  # 交集
    assert a.get("/api/data/stats/tokens", params={"user": 99999}).status_code == 404


def test_admin_overview_and_sessions_all(world):
    a = world.c["admin"]
    assert len(a.get("/api/data/sessions", params={"range": "all"}).json()) == 4
    assert a.get(f"/api/data/sessions/{SESSION_IDS['bob']}").status_code == 200
    ov = a.get("/api/data/overview").json()
    assert {"tokens", "bySource", "topProjects", "skills", "hourly", "recentSessions", "timezone"} <= set(ov)


def test_admin_stats_summary_breakdowns(world):
    r = world.c["admin"].get("/api/admin/stats/summary", params={"range": "all"})
    assert r.status_code == 200
    s = r.json()
    assert s["tokens"]["total"] == EXPECTED["all_total"]
    by_user = {u["account"]: u for u in s["byUser"]}
    assert by_user["alice"]["total"] == 4500 and by_user["alice"]["machines"] == 1
    assert by_user["carol"]["total"] == 6000 and by_user["carol"]["sessions"] == 2
    assert by_user["bob"]["total"] == 600
    by_machine = {m["hostname"].lower(): m for m in s["byMachine"]}
    assert by_machine["host-a"]["total"] == 5100 and by_machine["host-a"]["osUsers"] == 2
    assert by_machine["host-b"]["total"] == 6000
    assert sum(x["total"] for x in s["byUser"]) == EXPECTED["all_total"]
    assert {x["source"] for x in s["bySource"]} == {"claude-code", "codex", "gemini"}
    owners = {(i["hostname"], i["osUser"]): i["owner"] for i in s["identities"]}
    assert owners[("HOST-A", "alice")] == "alice" and owners[("HOST-B", "carol")] == "carol"
    assert {"byModel", "topProjects", "skills", "hourly"} <= set(s)


def test_unmapped_identity_goes_to_unassigned_bucket(world):
    with world.app.app.state.pools.write.connection() as conn:
        conn.execute("DELETE FROM user_machine WHERE user_id = %s", (world.ids["bob"],))
    s = world.c["admin"].get("/api/admin/stats/summary", params={"range": "all"}).json()
    unassigned = [u for u in s["byUser"] if u["userId"] is None]
    assert len(unassigned) == 1 and unassigned[0]["total"] == 600 and unassigned[0]["account"] is None


def test_admin_summary_can_be_scoped(world):
    s = world.c["admin"].get("/api/admin/stats/summary", params={"range": "all", "hostname": "host-b"}).json()
    assert s["tokens"]["total"] == 6000 and [m["hostname"] for m in s["byMachine"]] == ["HOST-B"]


def test_admin_stats_summary_forbidden_for_users(world):
    assert world.c["alice"].get("/api/admin/stats/summary").status_code == 403
    assert TestClient(world.app.app).get("/api/admin/stats/summary").status_code == 401


# ---- 驗證、未登入、時區 ----

def test_all_data_endpoints_require_login(client):
    anon = TestClient(client.app)
    for url in ("/api/data/overview", "/api/data/stats/tokens", "/api/data/stats/projects", "/api/data/stats/skills",
                "/api/data/stats/hourly", "/api/data/sessions", "/api/data/search", "/api/data/sessions/x", "/api/data/sessions/x/outputs"):
        assert anon.get(url).status_code == 401, url


def test_parameter_validation(world):
    c = world.c["admin"]
    assert c.get("/api/data/stats/tokens", params={"range": "yesterday"}).status_code == 422
    assert c.get("/api/data/sessions", params={"limit": 0}).status_code == 422
    assert c.get("/api/data/sessions", params={"limit": 500}).status_code == 422
    assert c.get("/api/data/sessions", params={"offset": -1}).status_code == 422
    assert c.get("/api/data/search", params={"q": "x" * 201}).status_code == 422


def test_sql_injection_attempts_are_inert(world):
    c = world.c["alice"]
    evil = "'; DROP TABLE session; --"
    assert c.get("/api/data/search", params={"q": evil}).json()["total"] == 0
    assert c.get("/api/data/sessions/" + evil).status_code == 404
    assert totals(c, source=evil)["total"] == 0
    assert totals(c)["total"] == 4500  # 資料表仍在


def test_timezone_parameter_and_fallback(world):
    c = world.c["alice"]
    tp = c.get("/api/data/stats/hourly", params={"range": "all", "tz": "UTC"}).json()
    tt = c.get("/api/data/stats/hourly", params={"range": "all", "tz": "Asia/Taipei"}).json()
    assert tp["timezone"] == "UTC" and tt["timezone"] == "Asia/Taipei"
    assert sum(p["messages"] for p in tp["series"]) == sum(p["messages"] for p in tt["series"]) == 2
    assert tp["series"][0]["hour"] != tt["series"][0]["hour"]  # 台北比 UTC 快 8 小時
    bad = c.get("/api/data/stats/hourly", params={"range": "all", "tz": "Not/AZone"}).json()
    assert bad["timezone"] == "Asia/Taipei"  # 不合法時退回預設


def test_pagination(world):
    a = world.c["admin"]
    page1 = a.get("/api/data/sessions", params={"range": "all", "limit": 2, "offset": 0}).json()
    page2 = a.get("/api/data/sessions", params={"range": "all", "limit": 2, "offset": 2}).json()
    assert len(page1) == 2 and len(page2) == 2
    assert not {s["sessionId"] for s in page1} & {s["sessionId"] for s in page2}
    only_project = a.get("/api/data/sessions", params={"range": "all", "projectId": page1[0]["projectId"]}).json()
    assert all(s["projectId"] == page1[0]["projectId"] for s in only_project)


def test_search_blank_returns_recent_and_snippets(world):
    r = world.c["admin"].get("/api/data/search", params={"q": "", "limit": 3}).json()
    assert r["total"] == 10 and len(r["hits"]) == 3
    ts = [h["ts"] for h in r["hits"]]
    assert ts == sorted(ts, reverse=True)
    hit = world.c["alice"].get("/api/data/search", params={"q": "ALPHA"}).json()["hits"][0]  # 不分大小寫
    assert "alpha" in hit["snippet"].lower()


# ---- Session 清單的內容搜尋 ----

def sessions_q(c, q, **params):
    r = c.get("/api/data/sessions", params={"range": "all", "q": q, **params})
    assert r.status_code == 200, r.text
    return r.json()


def test_session_search_matches_content_within_scope(world):
    [hit] = sessions_q(world.c["alice"], "ALPHA")  # 不分大小寫；carol 的 alpha 不可出現
    assert hit["sessionId"] == SESSION_IDS["alice"] and hit["matchCount"] == 2
    assert "alpha" in hit["snippet"].lower()
    assert hit["messages"] == 4 and hit["tokens"] == 4500  # 摘要仍是整個 session，不受命中筆數影響
    assert sessions_q(world.c["alice"], "祕密") == []  # bob 的內容
    assert [s["sessionId"] for s in sessions_q(world.c["bob"], "祕密")] == [SESSION_IDS["bob"]]
    assert sessions_q(world.c["dave"], "alpha") == []
    assert {s["sessionId"] for s in sessions_q(world.c["admin"], "alpha")} == {SESSION_IDS["alice"], SESSION_IDS["carol"]}


def test_session_search_title_only_literal_and_blank(world):
    a = world.c["admin"]
    plain = a.get("/api/data/sessions", params={"range": "all"}).json()
    assert sessions_q(a, "  ") == plain and "matchCount" not in plain[0]
    for literal in ("%", "_", "\\"):  # 萬用字元視為一般文字
        assert all(literal in (s["snippet"] or "") + (s["title"] or "") for s in sessions_q(a, literal))
    import psycopg

    with psycopg.connect(world.app.settings.conninfo(), autocommit=True) as conn:  # web 角色不寫 public，另開測試連線
        conn.execute("UPDATE public.session SET title = 'zz-title-only' WHERE session_id = %s", (SESSION_IDS["bob"],))
    [hit] = sessions_q(a, "zz-title")
    assert hit["sessionId"] == SESSION_IDS["bob"] and hit["matchCount"] == 0 and hit["snippet"] is None
    assert sessions_q(world.c["alice"], "zz-title") == []


def test_session_search_parameter_limits_and_scope(world):
    assert world.c["admin"].get("/api/data/sessions", params={"q": "x" * 201}).status_code == 422
    assert world.c["alice"].get("/api/data/sessions", params={"q": "alpha", "user": world.ids["bob"]}).status_code == 403
