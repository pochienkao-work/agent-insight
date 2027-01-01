"""Agent Coaching 分析批次、Coverage、Skill 三態（step-003）。

使用 conftest 的暫時資料庫與 seed：
  alice  HOST-A/alice  claude-code  2 個 user 輪、2 則 assistant 文字、2 個 tool_call（Edit 有 file_path、Skill）、有 model、skill 歸屬 brainstorm、/brainstorm 指令
  bob    HOST-A/bob    codex        1 個 user 輪、1 則 assistant 文字、無 tool_call、有 model
  carol  HOST-B/carol  claude-code  1 個 user 輪、1 則 assistant 文字、有 model
                       gemini       1 個 user 輪、1 則 assistant 文字、有 model（gemini-x）
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import psycopg
import pytest
from fastapi.testclient import TestClient

from app import security
from app.coach import analysis, batch, feasibility
from tests.conftest import add_machine, insert_user, login, new_session

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD


@pytest.fixture()
def admin(client):
    c = TestClient(client.app)
    assert login(c, "admin", ADMIN_PW).status_code == 200
    return c


@pytest.fixture()
def people(client):
    """alice／bob／carol 都已對應各自的（電腦, 帳號）。"""
    ids = {}
    for name, host in (("alice", "HOST-A"), ("bob", "HOST-A"), ("carol", "HOST-B")):
        ids[name] = insert_user(client, name, f"{name}-pw")
        add_machine(client, ids[name], host, name)
    return ids


def _period():
    now = datetime.now(timezone.utc)
    return {"periodFrom": (now - timedelta(days=7)).isoformat(), "periodTo": (now + timedelta(days=1)).isoformat()}


def _run(admin, **extra):
    r = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json={**_period(), **extra})
    assert r.status_code == 202, r.text
    return r.json()


def _rows(client, sql, params=()):
    with client.app.state.pools.write.connection() as conn:
        return conn.execute(sql, params).fetchall()


def _normalized(client, run_id):
    """去掉 id／run_id 後的結果列，用來比對可重現性。"""
    tasks = _rows(
        client,
        "SELECT user_id, source, session_id, started_at, ended_at, user_turns, assistant_msgs, assistant_text_msgs, tool_calls, "
        "file_tool_calls, f_user, f_multi, f_asst, f_tool, f_file, f_model FROM coach_task WHERE run_id = %s ORDER BY user_id, source, session_id",
        (run_id,),
    )
    cov = _rows(
        client,
        "SELECT user_id, source, behavior, observable_sessions, total_sessions, coverage FROM coach_coverage WHERE run_id = %s "
        "ORDER BY user_id, source, behavior",
        (run_id,),
    )
    skills = _rows(
        client,
        "SELECT user_id, source, skill_name, called_calls, attributed_msgs, mentioned_msgs FROM coach_skill_stat WHERE run_id = %s "
        "ORDER BY user_id, source, skill_name",
        (run_id,),
    )
    return tasks, cov, skills


# ---------------------------------------------------------------- migration

def test_migration_003_tables_and_default_rule_set(client):
    schema = client.settings.web_schema
    with psycopg.connect(client.settings.conninfo()) as conn:
        web = {r[0] for r in conn.execute("SELECT table_name FROM information_schema.tables WHERE table_schema=%s", (schema,))}
        public = {r[0] for r in conn.execute("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")}
        applied = {r[0] for r in conn.execute(f'SELECT version FROM "{schema}".schema_migrations')}
    assert {"coach_rule_set", "coach_run", "coach_task", "coach_coverage", "coach_skill_stat", "coach_setting"} <= web
    assert not any(t.startswith("coach_") for t in public)
    assert "003_coach_run_coverage" in applied
    rows = _rows(client, "SELECT version, is_active, params FROM coach_rule_set ORDER BY version")
    # v1 是 migration 內建的初始規則集（僅參數）；啟動時再播種含行為規則的 v2 並啟用（step-004）
    assert [r[0] for r in rows] == [1, 2] and [r[1] for r in rows] == [False, True]
    assert rows[0][2] == {"coverage_threshold": 0.5, "min_tasks": 5}
    assert rows[1][2]["coverage_threshold"] == 0.5 and rows[1][2]["min_tasks"] == 5


def test_only_one_active_rule_set_allowed(client):
    with pytest.raises(psycopg.errors.UniqueViolation):
        with client.app.state.pools.write.connection() as conn:
            conn.execute("INSERT INTO coach_rule_set (version, is_active) VALUES (99, true)")


# ---------------------------------------------------------------- 授權

def test_run_endpoints_require_admin(client):
    insert_user(client, "alice", "alice-pw")
    calls = [
        ("post", "/api/admin/coach/runs", {}),
        ("get", "/api/admin/coach/runs", None),
        ("get", "/api/admin/coach/runs/1", None),
        ("post", "/api/admin/coach/runs/1/rerun", None),
        ("get", "/api/admin/coach/schedule", None),
        ("put", "/api/admin/coach/schedule", {"enabled": True, "hour": 3}),
        ("get", "/api/admin/coach/rule-sets", None),
        ("get", "/api/admin/coach/feasibility", None),
        ("get", "/api/admin/coach/data-volume", None),
    ]
    anon = TestClient(client.app)
    for m, u, b in calls:
        assert getattr(anon, m)(u, **({"json": b} if b is not None else {})).status_code == 401, (m, u)
    login(client, "alice", "alice-pw")
    for m, u, b in calls:
        assert getattr(client, m)(u, **({"json": b} if b is not None else {})).status_code == 403, (m, u)


# ---------------------------------------------------------------- 批次與任務旗標

def test_run_computes_task_flags_per_session(client, admin, people):
    run = _run(admin)
    assert run["status"] == "succeeded" and run["error"] is None and run["durationMs"] is not None
    assert run["stats"]["tasks"] == 4 and run["stats"]["users"] == 3
    assert run["stats"]["unmappedSessions"] == 0 and run["stats"]["sessionsInPeriod"] == 4
    assert run["stats"]["tasksBySource"] == {"claude-code": 2, "codex": 1, "gemini": 1}
    cols = "f_user, f_multi, f_asst, f_tool, f_file, f_model, user_turns, assistant_text_msgs, tool_calls, file_tool_calls"
    alice = _rows(client, f"SELECT {cols} FROM coach_task WHERE user_id = %s", (people["alice"],))[0]
    assert alice == (True, True, True, True, True, True, 2, 2, 2, 1)
    bob = _rows(client, f"SELECT {cols} FROM coach_task WHERE user_id = %s", (people["bob"],))[0]
    assert bob == (True, False, True, False, False, True, 1, 1, 0, 0)  # 單輪、無工具


def test_coverage_formula_matches_flags(client, admin, people):
    run = _run(admin)
    cov = {
        (r[0], r[1], r[2]): (r[3], r[4], float(r[5]))
        for r in _rows(client, "SELECT user_id, source, behavior, observable_sessions, total_sessions, coverage FROM coach_coverage WHERE run_id=%s", (run["id"],))
    }
    a, b = people["alice"], people["bob"]
    assert cov[(a, "claude-code", "skill_invocation")] == (1, 1, 1.0)   # 有 tool_call
    assert cov[(a, "claude-code", "requirement_refinement")] == (1, 1, 1.0)  # 2 個 user 輪
    assert cov[(a, "claude-code", "result_verification")] == (1, 1, 1.0)  # user＋asst 文字＋tool
    assert cov[(b, "codex", "skill_invocation")] == (0, 1, 0.0)  # codex 這個 session 沒有 tool_call
    assert cov[(b, "codex", "requirement_refinement")] == (0, 1, 0.0)  # 單輪
    assert cov[(b, "codex", "task_planning")] == (1, 1, 1.0)
    # 每個 (使用者, 來源) 都有完整的行為清單
    assert len([k for k in cov if k[0] == a and k[1] == "claude-code"]) == len(feasibility.BEHAVIORS)


def test_unmapped_identities_are_excluded_but_counted(client, admin):
    a = insert_user(client, "alice", "alice-pw")
    add_machine(client, a, "HOST-A", "alice")
    run = _run(admin)
    assert run["stats"]["tasks"] == 1 and run["stats"]["unmappedSessions"] == 3 and run["stats"]["unmappedIdentities"] == 2
    assert _rows(client, "SELECT DISTINCT user_id FROM coach_task WHERE run_id=%s", (run["id"],)) == [(a,)]


def test_cross_machine_data_is_merged_per_user(client, admin, insert_public_session):
    a = insert_user(client, "alice", "alice-pw")
    add_machine(client, a, "HOST-A", "alice")
    add_machine(client, a, "HOST-X", "alice2")
    insert_public_session("HOST-X", "alice2", n_user=1, n_asst=1, with_text=True)  # 同一人另一台電腦
    run = _run(admin)
    assert run["stats"]["tasks"] == 2 and run["stats"]["users"] == 1
    total = _rows(client, "SELECT total_sessions FROM coach_coverage WHERE run_id=%s AND user_id=%s AND source='claude-code' AND behavior='task_planning'", (run["id"], a))
    assert total == [(2,)]  # 兩台電腦的 session 合併計算


def test_sessions_without_user_text_are_excluded_from_denominator(client, admin, insert_public_session):
    a = insert_user(client, "alice", "alice-pw")
    add_machine(client, a, "HOST-X", "alice2")
    insert_public_session("HOST-X", "alice2", n_user=1, n_asst=1, with_text=False)  # 沒有任何文字
    run = _run(admin)
    assert run["stats"]["tasks"] == 0 and run["stats"]["excludedNoUserText"] == 1
    assert _rows(client, "SELECT count(*) FROM coach_coverage WHERE run_id=%s", (run["id"],)) == [(0,)]


def test_period_filters_sessions_by_first_ts(client, admin, people):
    far = {"periodFrom": "2020-01-01T00:00:00Z", "periodTo": "2020-02-01T00:00:00Z"}
    r = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json=far).json()
    assert r["status"] == "succeeded" and r["stats"]["tasks"] == 0 and r["stats"]["sessionsInPeriod"] == 0


# ---------------------------------------------------------------- 冪等與可重現（FR-005）

def test_rerun_same_period_and_rules_is_reproducible_and_supersedes(client, admin, people):
    first = _run(admin)
    before = _normalized(client, first["id"])
    p = {"periodFrom": first["periodFrom"], "periodTo": first["periodTo"]}
    second = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json=p).json()
    assert second["status"] == "succeeded" and second["id"] != first["id"]
    assert _normalized(client, second["id"]) == before  # 結果逐列一致
    assert admin.get(f"/api/admin/coach/runs/{first['id']}").json()["status"] == "superseded"
    # 舊批次的結果列已清除，沒有重複累積
    assert _rows(client, "SELECT count(*) FROM coach_task WHERE run_id=%s", (first["id"],)) == [(0,)]
    assert _rows(client, "SELECT count(*) FROM coach_task") == [(len(before[0]),)]


def test_explicit_rerun_endpoint_links_to_source_run(client, admin, people):
    first = _run(admin)
    again = admin.post(f"/api/admin/coach/runs/{first['id']}/rerun", params={"wait": "true"}).json()
    assert again["rerunOf"] == first["id"] and again["periodFrom"] == first["periodFrom"] and again["ruleVersion"] == 2
    assert admin.post("/api/admin/coach/runs/99999/rerun").status_code == 404


def test_different_rule_versions_keep_their_own_results(client, admin, people):
    first = _run(admin)
    with client.app.state.pools.write.connection() as conn:
        rid = conn.execute("INSERT INTO coach_rule_set (version, name, params) VALUES (3, 'v3', '{\"coverage_threshold\":0.6,\"min_tasks\":3}') RETURNING id").fetchone()[0]
    p = {"periodFrom": first["periodFrom"], "periodTo": first["periodTo"], "ruleSetId": rid}
    v2 = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json=p).json()
    assert v2["status"] == "succeeded" and v2["ruleVersion"] == 3
    assert admin.get(f"/api/admin/coach/runs/{first['id']}").json()["status"] == "succeeded"  # 舊版結果保留
    assert _rows(client, "SELECT count(*) FROM coach_task WHERE run_id = ANY(%s)", ([first["id"], v2["id"]],))[0][0] == 8


def test_unknown_rule_set_is_404(admin):
    r = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json={**_period(), "ruleSetId": 99999})
    assert r.status_code == 404


# ---------------------------------------------------------------- 失敗與併發

def test_failed_run_records_error_and_keeps_previous_results(client, admin, people, monkeypatch):
    ok = _run(admin)
    p = {"periodFrom": ok["periodFrom"], "periodTo": ok["periodTo"]}
    monkeypatch.setattr(analysis, "analyze", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("模擬資料庫中斷")))
    bad = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json=p).json()
    assert bad["status"] == "failed" and "模擬資料庫中斷" in bad["error"] and bad["durationMs"] is not None
    assert admin.get(f"/api/admin/coach/runs/{ok['id']}").json()["status"] == "succeeded"  # 既有結果未被動到
    assert _rows(client, "SELECT count(*) FROM coach_task WHERE run_id=%s", (ok["id"],))[0][0] == 4
    monkeypatch.undo()
    retry = admin.post(f"/api/admin/coach/runs/{bad['id']}/rerun", params={"wait": "true"}).json()
    assert retry["status"] == "succeeded" and retry["rerunOf"] == bad["id"]


def test_only_one_running_batch_at_a_time(client, admin, people):
    with client.app.state.pools.write.connection() as conn:
        conn.execute(
            "INSERT INTO coach_run (trigger, period_from, period_to, rule_set_id, status) "
            "SELECT 'manual', now() - interval '1 day', now(), id, 'running' FROM coach_rule_set WHERE is_active"
        )
    r = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json=_period())
    assert r.status_code == 409 and "執行中" in r.json()["detail"]


def test_stale_running_batch_does_not_block(client, admin, people):
    with client.app.state.pools.write.connection() as conn:
        conn.execute(
            "INSERT INTO coach_run (trigger, period_from, period_to, rule_set_id, status, started_at) "
            "SELECT 'manual', now() - interval '1 day', now(), id, 'running', now() - interval '3 hours' FROM coach_rule_set WHERE is_active"
        )
    assert _run(admin)["status"] == "succeeded"
    assert _rows(client, "SELECT count(*) FROM coach_run WHERE status='failed' AND error LIKE %s", ("%逾時%",))[0][0] == 1


def test_startup_marks_leftover_running_as_failed(client):
    with client.app.state.pools.write.connection() as conn:
        conn.execute(
            "INSERT INTO coach_run (trigger, period_from, period_to, rule_set_id, status) "
            "SELECT 'manual', now() - interval '1 day', now(), id, 'running' FROM coach_rule_set WHERE is_active"
        )
    assert batch.fail_stale_runs(client.app.state.pools) == 1
    assert _rows(client, "SELECT status FROM coach_run") == [("failed",)]


def test_background_run_returns_immediately_with_running_or_done(client, admin, people):
    import time

    r = admin.post("/api/admin/coach/runs", json=_period())  # 不等待
    assert r.status_code == 202 and r.json()["status"] in ("running", "succeeded")
    rid = r.json()["id"]
    for _ in range(100):
        if admin.get(f"/api/admin/coach/runs/{rid}").json()["status"] == "succeeded":
            break
        time.sleep(0.1)
    assert admin.get(f"/api/admin/coach/runs/{rid}").json()["status"] == "succeeded"


@pytest.mark.parametrize(
    "body, code",
    [
        ({"periodFrom": "2026-01-01T00:00:00Z"}, 400),
        ({"periodFrom": "2026-02-01T00:00:00Z", "periodTo": "2026-01-01T00:00:00Z"}, 400),
        ({"periodFrom": "2024-01-01T00:00:00Z", "periodTo": "2026-01-01T00:00:00Z"}, 400),
    ],
)
def test_period_validation(admin, body, code):
    assert admin.post("/api/admin/coach/runs", params={"wait": "true"}, json=body).status_code == code


def test_default_period_is_last_30_days_in_local_timezone():
    now = datetime(2026, 11, 2, 21, 30, tzinfo=timezone.utc)  # 台北 2026-11-03 05:30
    f, t = batch.default_period(now, "Asia/Taipei")
    assert t.astimezone(ZoneInfo("Asia/Taipei")) == datetime(2026, 11, 4, tzinfo=ZoneInfo("Asia/Taipei"))
    assert (t - f).days == 30


# ---------------------------------------------------------------- 唯讀

def test_batch_never_writes_agentmonitor_tables(client, admin, people):
    def counts():
        with psycopg.connect(client.settings.conninfo()) as conn:
            return [conn.execute(f"SELECT count(*) FROM public.{t}").fetchone()[0] for t in ("session", "message", "message_part", "tool_call", "usage")]

    before = counts()
    _run(admin)
    _run(admin)
    assert counts() == before


# ---------------------------------------------------------------- Skill 三態（FR-003）

def test_skill_three_states_are_separate(client, admin, people):
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    body = ca.get("/api/coach/me/skills").json()
    assert body["installed"] is None and "沒有資料來源" in body["installedNote"]
    s = {(x["source"], x["skill"]): x for x in body["skills"]}
    brain = s[("claude-code", "brainstorm")]
    assert brain["called"] == 1 and brain["attributedMessages"] == 1 and brain["mentioned"] == 1
    assert body["subjectCode"].startswith("U-")
    # 沒有 Skill 紀錄的人是空清單
    cb = new_session(client, "bob", "bob-pw")
    assert cb.get("/api/coach/me/skills").json()["skills"] == []


def test_skill_mention_matches_whole_names_only():
    p = analysis._mention_pattern("plan")
    assert p.search("請用 /plan 規劃") and p.search("Plan:") and p.search("use plan.")
    assert not p.search("planning") and not p.search("explain-plan") and not p.search("airplane")
    assert analysis._mention_pattern("ag:brainstorm").search("run ag:brainstorm now")


# ---------------------------------------------------------------- 個人 coverage 與授權

def test_subject_coverage_status_and_permissions(client, admin, people, insert_public_session):
    # 讓 alice 的 claude-code 達到 5 個有文字的 task，才會從『資料不足』變成可評估
    for _ in range(4):
        insert_public_session("HOST-A", "alice", n_user=2, n_asst=1, with_text=True)
    _run(admin)
    ca = new_session(client, "alice", "alice-pw")
    body = ca.get("/api/coach/me/coverage").json()
    claude = next(s for s in body["sources"] if s["source"] == "claude-code")
    assert claude["tasks"] == 5
    st = {b["behavior"]: b for b in claude["behaviors"]}
    assert st["problem_definition"]["status"] == "sufficient" and st["problem_definition"]["coverage"] == 1.0
    assert st["skill_invocation"]["status"] == "insufficient"  # 只有 1/5 有工具 → 低於 50% 門檻
    assert st["requirement_refinement"]["coverage"] == 1.0
    assert body["params"]["min_tasks"] == 5 and body["run"]["status"] == "succeeded"
    # bob 的 codex 只有 1 個任務 → 任務數不足
    cb = new_session(client, "bob", "bob-pw")
    bsrc = cb.get("/api/coach/me/coverage").json()["sources"][0]
    assert bsrc["source"] == "codex"
    bst = {b["behavior"]: b["status"] for b in bsrc["behaviors"]}
    assert bst["problem_definition"] == "insufficient"  # 只有 1 個任務，低於最少任務數
    assert bst["review"] == "unavailable" and bst["rework"] == "unavailable"  # Codex 沒有這類資料
    assert "sufficient" not in bst.values()
    # 授權：他人 403、管理員可看、不存在 404
    assert ca.get(f"/api/coach/subjects/{people['bob']}/coverage").status_code == 403
    assert ca.get(f"/api/coach/subjects/{people['bob']}/skills").status_code == 403
    assert admin.get(f"/api/coach/subjects/{people['alice']}/coverage").status_code == 200
    assert admin.get("/api/coach/subjects/99999/coverage").status_code == 404
    assert TestClient(client.app).get("/api/coach/me/coverage").status_code == 401
    log = admin.get("/api/admin/coach/access-log", params={"action": "subject.coverage"}).json()
    assert any(not e["allowed"] for e in log) and any(e["allowed"] for e in log)


def test_coverage_before_any_run_is_empty_not_error(client, people):
    ca = new_session(client, "alice", "alice-pw")
    body = ca.get("/api/coach/me/coverage").json()
    assert body["run"] is None and body["sources"] == []
    assert ca.get("/api/coach/me/skills").json()["skills"] == []


# ---------------------------------------------------------------- 可行性矩陣與彙總

def test_feasibility_overview_combines_static_and_live(client, admin, people):
    empty = admin.get("/api/admin/coach/feasibility").json()
    assert empty["run"] is None and len(empty["behaviors"]) == len(feasibility.BEHAVIORS)
    assert all(v["coverage"] is None for b in empty["behaviors"] for v in b["sources"].values())
    _run(admin)
    body = admin.get("/api/admin/coach/feasibility").json()
    assert body["sources"] == ["claude-code", "codex", "gemini", "antigravity", "copilot"]
    assert body["tasksBySource"] == {"claude-code": 2, "codex": 1, "gemini": 1}
    rv = next(b for b in body["behaviors"] if b["key"] == "result_verification")
    assert rv["level"] == "B" and rv["requires"] == ["f_user", "f_asst", "f_tool"]
    assert rv["sources"]["claude-code"]["static"] == "partial" and rv["sources"]["copilot"]["static"] == "no"
    assert rv["sources"]["claude-code"]["observable"] == 1 and rv["sources"]["claude-code"]["total"] == 2
    assert rv["sources"]["claude-code"]["coverage"] == 0.5
    assert rv["sources"]["copilot"]["coverage"] is None  # 沒有任務 → 不是 0%
    # 彙總不含個人資料
    assert "alice" not in json.dumps(body) and "U-" not in json.dumps(body)


def test_feasibility_levels_follow_the_step001_matrix():
    by = {b.key: b for b in feasibility.BEHAVIORS}
    assert by["skill_invocation"].level == "A" and by["result_verification"].level == "B" and by["problem_definition"].level == "C"
    assert "context_management" not in by  # MVP 不納入（資料不足）
    assert all(set(b.requires) <= set(feasibility.FLAGS) for b in feasibility.BEHAVIORS)


# ---------------------------------------------------------------- 排程

def test_schedule_get_put_and_validation(admin):
    s = admin.get("/api/admin/coach/schedule").json()
    assert s["enabled"] is True and s["hour"] == 3 and s["timezone"]
    assert admin.put("/api/admin/coach/schedule", json={"enabled": False, "hour": 5}).json()["hour"] == 5
    assert admin.get("/api/admin/coach/schedule").json()["enabled"] is False
    assert admin.put("/api/admin/coach/schedule", json={"enabled": True, "hour": 24}).status_code == 422
    assert admin.put("/api/admin/coach/schedule", json={"enabled": True}).status_code == 422
    assert any(e["action"] == "schedule.update" for e in admin.get("/api/admin/coach/access-log").json())


def test_scheduled_tick_runs_once_per_day_after_the_configured_hour(client, people):
    pools, settings = client.app.state.pools, client.app.state.settings
    tz = ZoneInfo(settings.default_timezone)
    day = datetime.now(tz).replace(hour=0, minute=0, second=0, microsecond=0)
    before_hour = (day + timedelta(hours=2)).astimezone(timezone.utc)
    after_hour = (day + timedelta(hours=4)).astimezone(timezone.utc)
    assert batch.scheduled_tick(pools, settings, now=before_hour) is None  # 排程時間 03:00 之前不跑
    rid = batch.scheduled_tick(pools, settings, now=after_hour)
    assert rid is not None
    run = batch.get_run(pools, rid)
    assert run["trigger"] == "schedule" and run["status"] == "succeeded" and run["triggeredBy"] == "system"
    assert batch.scheduled_tick(pools, settings, now=after_hour + timedelta(minutes=5)) is None  # 今天已跑過


def test_scheduled_tick_respects_disabled_and_failure_backoff(client, people):
    pools, settings = client.app.state.pools, client.app.state.settings
    tz = ZoneInfo(settings.default_timezone)
    now = (datetime.now(tz).replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(hours=5)).astimezone(timezone.utc)
    batch.set_schedule(pools, False, 3, "test")
    assert batch.scheduled_tick(pools, settings, now=now) is None
    batch.set_schedule(pools, True, 3, "test")
    with pools.write.connection() as conn:
        conn.execute(
            "INSERT INTO coach_run (trigger, period_from, period_to, rule_set_id, status, started_at, error) "
            "SELECT 'schedule', %s, %s, id, 'failed', %s, 'x' FROM coach_rule_set WHERE is_active",
            (now - timedelta(days=30), now, now - timedelta(minutes=10)),
        )
    assert batch.scheduled_tick(pools, settings, now=now) is None  # 剛失敗 10 分鐘：不立刻重試
    assert batch.scheduled_tick(pools, settings, now=now + timedelta(minutes=61)) is not None  # 超過間隔才重試


def test_new_scheduled_run_supersedes_previous_scheduled_run(client, people):
    pools = client.app.state.pools
    now = datetime.now(timezone.utc)
    r1 = batch.run_analysis(pools, trigger="schedule", triggered_by="system", period_from=now - timedelta(days=30), period_to=now + timedelta(days=1))
    r2 = batch.run_analysis(pools, trigger="schedule", triggered_by="system", period_from=now - timedelta(days=29), period_to=now + timedelta(days=2))
    assert batch.get_run(pools, r1["id"])["status"] == "superseded" and r2["status"] == "succeeded"
    # 手動批次不會被排程批次取代
    m = batch.run_analysis(pools, trigger="manual", triggered_by="admin", period_from=now - timedelta(days=5), period_to=now + timedelta(days=1))
    r3 = batch.run_analysis(pools, trigger="schedule", triggered_by="system", period_from=now - timedelta(days=28), period_to=now + timedelta(days=3))
    assert batch.get_run(pools, m["id"])["status"] == "succeeded" and batch.get_run(pools, r2["id"])["status"] == "superseded"
    assert r3["status"] == "succeeded"


# ---------------------------------------------------------------- 資料量（A6）

def test_data_volume_reports_rows_and_bytes(client, admin, people):
    _run(admin)
    v = admin.get("/api/admin/coach/data-volume").json()
    assert v["coach_task"]["rows"] == 4 and v["coach_run"]["rows"] == 1 and v["coach_task"]["bytes"] > 0
    assert v["coach_coverage"]["rows"] == 4 * len(feasibility.BEHAVIORS)


# ---------------------------------------------------------------- 靜態可偵測性門檻（以真實資料驗證時發現的問題）

def _task(source, **flags):
    f = {k: True for k in feasibility.FLAGS}
    f.update(flags)
    return analysis.TaskFeature(1, source, "s", None, None, 2, 1, 1, 1, 1, f)


def test_behavior_without_source_support_is_never_observable():
    # 同樣所有旗標皆為真：Claude 有 sidechain／Task 資料可算委派，Gemini（Antigravity）沒有
    cov = analysis.compute_coverage([_task("claude-code"), _task("gemini"), _task("copilot")])
    assert cov[(1, "claude-code", "delegation")] == (1, 1)
    assert cov[(1, "gemini", "delegation")] == (0, 1)
    assert cov[(1, "copilot", "problem_definition")] == (0, 1)  # Copilot 本機資料為空，不因旗標而顯示 100%
    assert cov[(1, "gemini", "problem_definition")] == (1, 1)  # 有支援的行為仍照旗標計算


def test_status_unavailable_when_static_detectability_is_no():
    from app.coach import queries

    params = {"coverage_threshold": 0.5, "min_tasks": 5}
    assert queries._status(0.0, 10, params, "no") == "unavailable"
    assert queries._status(0.9, 10, params, "partial") == "sufficient"
    assert queries._status(0.4, 10, params, "yes") == "insufficient"
    assert queries._status(1.0, 4, params, "yes") == "insufficient"  # 任務數不足
    assert queries._status(None, 0, params, "yes") == "none"


# ---------------------------------------------------------------- 資料類別 Coverage（plan codex-gemini-coverage-20261104 / step-002）

def test_data_category_unsupported_source_is_never_observable():
    # 所有旗標皆為真：Claude 有用量；Gemini（Antigravity）／Copilot 的紀錄沒有 token，不可因旗標而顯示 100%
    cov = analysis.compute_data_coverage([_task("claude-code"), _task("codex"), _task("gemini"), _task("copilot")])
    assert cov[(1, "claude-code", "usage")] == (1, 1)
    assert cov[(1, "codex", "usage")] == (1, 1)
    assert cov[(1, "gemini", "usage")] == (0, 1)
    assert cov[(1, "copilot", "response_text")] == (0, 1)
    # 測試／建置事件：Claude、Codex 支援；Copilot 沒有
    assert cov[(1, "claude-code", "test_event")] == (1, 1)
    assert cov[(1, "copilot", "test_event")] == (0, 1)
    # 每個 (使用者, 來源) 都有完整的資料類別清單
    assert len([k for k in cov if k[1] == "gemini"]) == len(feasibility.DATA_CATEGORIES)


def test_data_category_follows_flags_when_supported():
    cov = analysis.compute_data_coverage([_task("codex", f_usage=False, f_file=False)])
    assert cov[(1, "codex", "usage")] == (0, 1)
    assert cov[(1, "codex", "file_path")] == (0, 1)
    assert cov[(1, "codex", "tool_call")] == (1, 1)


def test_flags_include_data_flags_with_defaults():
    f = analysis._flags(1, 1, 1, 0, True)
    assert f["f_usage"] is False and f["f_skill"] is False and f["f_test"] is False
    g = analysis._flags(1, 1, 1, 1, True, True, 2, 1)
    assert g["f_usage"] and g["f_skill"] and g["f_test"]


def test_capability_category_never_reports_insufficient():
    from app.coach import queries

    params = {"coverage_threshold": 0.5, "min_tasks": 5}
    skill = feasibility.data_category("skill")      # capability
    usage = feasibility.data_category("usage")      # completeness
    assert queries._category_status(skill, 0.01, 1, 100, params, "partial") == "observed"
    assert queries._category_status(skill, 0.0, 0, 100, params, "partial") == "not_observed"  # 不是 insufficient
    assert queries._category_status(skill, 0.0, 0, 100, params, "no") == "unavailable"
    assert queries._category_status(usage, 0.2, 20, 100, params, "yes") == "insufficient"      # 缺漏才算資料不足
    assert queries._category_status(usage, 0.0, 0, 100, params, "no") == "unavailable"
    assert queries._category_status(usage, None, 0, 0, params, "yes") == "none"


def test_data_coverage_rows_persisted_per_user_source(client, admin, people):
    run = _run(admin)
    rows = _rows(client, "SELECT user_id, source, category, observable_sessions, total_sessions FROM coach_data_coverage WHERE run_id=%s", (run["id"],))
    a = people["alice"]
    mine = [r for r in rows if r[0] == a and r[1] == "claude-code"]
    assert len(mine) == len(feasibility.DATA_CATEGORIES)
    by_cat = {r[2]: (r[3], r[4]) for r in mine}
    assert by_cat["tool_call"][1] >= 1 and by_cat["test_event"][0] == 0  # 假資料沒有測試／建置指令


def test_data_category_skip_omits_rows_instead_of_reporting_zero():
    # 資料庫尚未升級（沒有 action_kind 欄位）時，整個類別不寫入任何列——不能把『沒計算』當成『沒觀察到』
    cov = analysis.compute_data_coverage([_task("claude-code"), _task("codex")], frozenset({"test_event"}))
    assert not [k for k in cov if k[2] == "test_event"]
    assert (1, "codex", "usage") in cov


def test_session_sql_gates_action_kind_column():
    with_col = analysis.session_features_sql(True)
    without = analysis.session_features_sql(False)
    assert "t.action_kind" in with_col and "t.action_kind" not in without
    assert "{test_expr}" not in with_col and "{test_expr}" not in without
    assert analysis.ACTION_KIND_MIGRATION == 7


def test_test_event_flag_counts_test_lint_build_but_not_commit(client, admin, people):
    a = people["alice"]
    with client.app.state.pools.write.connection() as conn:
        # 把 alice 的 claude-code session 的第一個 tool_call 標成 lint；commit 不算測試／建置事件
        conn.execute(
            "UPDATE public.tool_call SET action_kind = 'lint' WHERE tool_use_id = ("
            "SELECT t.tool_use_id FROM public.tool_call t JOIN public.message m ON m.id = t.message_id JOIN public.session s ON s.session_id = m.session_id "
            "WHERE s.source = 'claude-code' AND s.os_user = 'alice' ORDER BY t.tool_use_id LIMIT 1)"
        )
    run = _run(admin)
    rows = {r[0]: (r[1], r[2]) for r in _rows(client, "SELECT category, observable_sessions, total_sessions FROM coach_data_coverage WHERE run_id=%s AND user_id=%s AND source='claude-code'", (run["id"], a))}
    assert rows["test_event"][0] >= 1
    assert run["stats"]["testEventsAvailable"] is True


def test_older_agentmonitor_db_skips_test_event_category(client, admin, people):
    # AgentMonitor 資料庫還沒套用 migration 007：不計算測試／建置事件，也不寫入任何列（不可當成『沒觀察到』）
    with client.app.state.pools.write.connection() as conn:
        removed = [r[0] for r in conn.execute("DELETE FROM public.schema_migrations WHERE version >= '007' RETURNING version").fetchall()]
    try:
        run = _run(admin)
        assert run["stats"]["testEventsAvailable"] is False
        cats = {r[0] for r in _rows(client, "SELECT DISTINCT category FROM coach_data_coverage WHERE run_id=%s", (run["id"],))}
        assert "test_event" not in cats and "usage" in cats
        # 管理端矩陣：該類別標為來源／環境不可用，而不是『本期未觀察到』
        ov = admin.get("/api/admin/coach/feasibility").json()
        te = next(c for c in ov["dataCategories"] if c["key"] == "test_event")
        assert all(cell["status"] in ("unavailable", "none") for cell in te["sources"].values())
        assert any("尚未升級" in cell["note"] for cell in te["sources"].values())
    finally:
        with client.app.state.pools.write.connection() as conn:
            for version in removed:
                conn.execute("INSERT INTO public.schema_migrations (version) VALUES (%s) ON CONFLICT DO NOTHING", (version,))
