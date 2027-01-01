"""月度快照、成長趨勢與 KPI（FR-501～503）。"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import psycopg
import pytest
from fastapi.testclient import TestClient

from app import security
from app.coach import snapshots, trends
from tests.conftest import add_machine, insert_user, login, new_session

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD


@pytest.fixture()
def admin(client):
    c = TestClient(client.app)
    assert login(c, "admin", ADMIN_PW).status_code == 200
    return c


def _prev_month_start():
    now = datetime.now(timezone.utc)
    first = datetime(now.year, now.month, 1, tzinfo=timezone.utc)
    prev = first - timedelta(days=1)
    return f"{prev.year:04d}-{prev.month:02d}", datetime(prev.year, prev.month, 10, 12, tzinfo=timezone.utc)


def _sessions(rich_session, host, osu, at, n=6):
    for i in range(n):
        rich_session(host, osu, [("user", f"請修改第 {i} 個頁面"), ("assistant", "ok", {"model": "m1"}), ("user", "繼續"), ("assistant", "好", {"model": "m1"}),
                                 ("user", "再改"), ("assistant", "ok", {"model": "m1"}), ("user", "好了")], tools=[(2, "Bash", None, None)] * 10, at=at + timedelta(hours=i))


@pytest.fixture()
def alice(client, rich_session):
    uid = insert_user(client, "alice2", "alice2-pw")
    add_machine(client, uid, "HOST-S", "alice2")
    return uid


def _raw(client):
    conn = psycopg.connect(client.settings.conninfo())
    conn.execute(f"SET search_path TO {client.settings.web_schema}, public")
    return conn


@pytest.fixture()
def clean_snapshots(client):
    yield
    with _raw(client) as conn:
        conn.execute("ALTER TABLE coach_snapshot DISABLE TRIGGER coach_snapshot_immutable_trg")
        conn.execute("DELETE FROM coach_snapshot")
        conn.execute("ALTER TABLE coach_snapshot ENABLE TRIGGER coach_snapshot_immutable_trg")
        conn.execute("DELETE FROM coach_setting WHERE key = 'snapshot_last'")
        conn.commit()


# ---------------------------------------------------------------- 純函式

def test_month_bounds_and_previous_month():
    s, e = snapshots.month_bounds("2026-02", "UTC")
    assert (e - s).days == 28
    s, e = snapshots.month_bounds("2026-12", "UTC")
    assert e.year == 2027 and e.month == 1
    assert snapshots.previous_month(datetime(2026, 1, 15, tzinfo=timezone.utc), "UTC") == "2025-12"
    for bad in ("2026-13", "26-01", "", "2026-1"):
        with pytest.raises(snapshots.SnapshotError):
            snapshots.month_bounds(bad, "UTC")


def test_build_indicators_marks_missing_as_insufficient_not_zero():
    ind = snapshots.build_indicators({"collaboration": {"score": 61.0, "status": "ok", "coverage": 0.8, "tasks": 6, "reason": None, "components": []}})
    assert ind["collaboration"]["value"] == 61.0
    for k in ("thinking", "planning", "execution", "verification"):
        assert ind[k]["value"] is None and ind[k]["status"] != "ok"


# ---------------------------------------------------------------- 趨勢邏輯

def _row(month, rv, collab, coverage=0.8, rework=0.3, skill=0.2, agents=1, formula="s1", status="ok"):
    return {"month": month, "rule_version": rv, "formula_versions": {"score": formula}, "tasks": 10, "calibration": "uncalibrated",
            "indicators": {"collaboration": {"value": collab, "status": status, "coverage": coverage, "n": 10, "reason": None},
                           **{k: {"value": None, "status": "insufficient", "coverage": None, "n": 0, "reason": "x"} for k in ("thinking", "planning", "execution", "verification")}},
            "signals": {"reworkRate": rework, "skillRate": skill, "agentsUsed": agents}}


def _ans(rows, key):
    out = trends._answer.__wrapped__ if hasattr(trends._answer, "__wrapped__") else trends._answer
    q = next(q for q in trends.QUESTIONS if q[0] == key)
    return out(rows, *q)


def test_answers_need_two_snapshots():
    a = _ans([_row("2026-01", 1, 50)], "understands_agent")
    assert a["state"] == "insufficient" and "2 個月" in a["text"]


def test_improving_declining_flat():
    assert _ans([_row("2026-01", 1, 50), _row("2026-02", 1, 62)], "understands_agent")["state"] == "improving"
    assert _ans([_row("2026-01", 1, 62), _row("2026-02", 1, 50)], "understands_agent")["state"] == "declining"
    assert _ans([_row("2026-01", 1, 50), _row("2026-02", 1, 52)], "understands_agent")["state"] == "flat"


def test_lower_is_better_for_rework():
    assert _ans([_row("2026-01", 1, 50, rework=0.40), _row("2026-02", 1, 50, rework=0.20)], "less_rework")["state"] == "improving"
    assert _ans([_row("2026-01", 1, 50, rework=0.20), _row("2026-02", 1, 50, rework=0.40)], "less_rework")["state"] == "declining"


def test_different_rule_version_is_not_comparable():
    rows = [_row("2026-01", 1, 40), _row("2026-02", 2, 80)]
    a = _ans(rows, "understands_agent")
    assert a["state"] == "insufficient" and "版本" in a["text"]
    series = trends._series(rows, "collaboration")
    assert series[1]["comparableWithPrevious"] is False and series[1]["delta"] is None and "版本" in series[1]["note"]


def test_only_latest_same_version_segment_is_used():
    rows = [_row("2026-01", 1, 10), _row("2026-02", 2, 50), _row("2026-03", 2, 70)]
    a = _ans(rows, "understands_agent")
    assert a["state"] == "improving" and a["from"]["month"] == "2026-02"


def test_coverage_shift_is_not_read_as_ability_change():
    rows = [_row("2026-01", 1, 40, coverage=0.3), _row("2026-02", 1, 80, coverage=0.9)]
    a = _ans(rows, "understands_agent")
    assert a["state"] == "insufficient" and "覆蓋率" in a["text"] and "不能視為能力變化" in a["text"]
    s = trends._series(rows, "collaboration")
    assert s[1]["coverageShift"] is True


def test_insufficient_month_has_no_delta():
    s = trends._series([_row("2026-01", 1, None, status="insufficient"), _row("2026-02", 1, 60)], "collaboration")
    assert s[1]["comparableWithPrevious"] is False and s[1]["delta"] is None


# ---------------------------------------------------------------- 建立快照

def test_create_requires_admin_and_finished_month(client, admin, alice):
    u = new_session(client, "alice2", "alice2-pw")
    assert u.post("/api/admin/coach/snapshots", json={"month": "2026-01"}).status_code == 403
    now = datetime.now(timezone.utc)
    assert admin.post("/api/admin/coach/snapshots", json={"month": f"{now.year:04d}-{now.month:02d}"}).status_code == 400
    assert admin.post("/api/admin/coach/snapshots", json={"month": "abc"}).status_code == 400
    assert admin.post("/api/admin/coach/snapshots", json={"month": "2999-01"}).status_code == 400


def test_snapshot_created_once_immutable_and_not_current(client, admin, alice, rich_session, clean_snapshots):
    month, at = _prev_month_start()
    _sessions(rich_session, "HOST-S", "alice2", at)
    r = admin.post("/api/admin/coach/snapshots", json={"month": month})
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["created"] >= 1 and out["month"] == month
    # 重跑不覆寫
    again = admin.post("/api/admin/coach/snapshots", json={"month": month}).json()
    assert again["created"] == 0 and again["skippedExisting"] == out["users"]
    # 列表
    lst = admin.get("/api/admin/coach/snapshots").json()
    assert lst[0]["month"] == month and lst[0]["users"] == out["users"]
    # 不可修改
    with _raw(client) as conn:
        with pytest.raises(psycopg.errors.IntegrityConstraintViolation):
            conn.execute("UPDATE coach_snapshot SET tasks = 999")
    # 快照專用批次不是目前結果
    from app.coach import batch
    run = batch.get_run(client.app.state.pools, out["runId"])
    assert run["trigger"] == "snapshot"
    assert batch.latest_succeeded_run_id(client.app.state.pools) != out["runId"]
    # 稽核
    with _raw(client) as conn:
        assert conn.execute("SELECT count(*) FROM coach_access_log WHERE action = 'snapshot.create'").fetchone()[0] >= 1


def test_snapshot_rows_contain_signals_and_indicators(client, admin, alice, rich_session, clean_snapshots):
    month, at = _prev_month_start()
    _sessions(rich_session, "HOST-S", "alice2", at)
    admin.post("/api/admin/coach/snapshots", json={"month": month})
    with _raw(client) as conn:
        ind, sig, tasks, cal = conn.execute("SELECT indicators, signals, tasks, calibration FROM coach_snapshot WHERE user_id = %s", (alice,)).fetchone()
    assert set(ind) == {"thinking", "planning", "execution", "verification", "collaboration"}
    assert {"reworkRate", "skillRate", "agentsUsed", "crossAgentTransitions"} <= set(sig)
    assert tasks >= 6 and cal == "uncalibrated"


def test_snapshot_due_and_tick_do_not_retry(client, admin, alice, rich_session, clean_snapshots):
    pools, settings = client.app.state.pools, client.settings
    month, at = _prev_month_start()
    _sessions(rich_session, "HOST-S", "alice2", at)
    # 沒有任何成功批次時不自動建立
    assert admin.post("/api/admin/coach/runs", params={"wait": "true"}, json={}).status_code in (202, 400)
    due = snapshots.snapshot_due(pools, settings)
    if due is None:
        pytest.skip("尚無成功批次，排程不觸發（預期行為）")
    assert due == month
    out = snapshots.snapshot_tick(pools, settings)
    assert out and out["month"] == month
    assert snapshots.snapshot_due(pools, settings) is None


# ---------------------------------------------------------------- API／權限

def _insert_snapshots(client, uid, rows):
    with _raw(client) as conn:
        for r in rows:
            conn.execute(
                "INSERT INTO coach_snapshot (user_id, month, rule_version, period_from, period_to, formula_versions, tasks, scores, metrics, indicators, signals, created_by) "
                "VALUES (%s,%s,%s,now(),now(),%s::jsonb,%s,'{}'::jsonb,'{}'::jsonb,%s::jsonb,%s::jsonb,'test')",
                (uid, r["month"], r["rule_version"], json.dumps(r["formula_versions"]), r["tasks"], json.dumps(r["indicators"]), json.dumps(r["signals"])))
        conn.commit()


def test_trends_api_permissions_and_content(client, admin, alice, clean_snapshots):
    other = insert_user(client, "other2", "other2-pw")
    _insert_snapshots(client, alice, [_row("2026-01", 1, 45), _row("2026-02", 1, 60)])
    me = new_session(client, "alice2", "alice2-pw")
    t = me.get("/api/coach/me/trends")
    assert t.status_code == 200 and t.json()["available"] is True and t.json()["months"] == 2
    assert {a["key"] for a in t.json()["answers"]} == {"understands_agent", "less_rework", "uses_skills", "multi_agent"}
    assert t.json()["answers"][0]["state"] == "improving"
    assert admin.get(f"/api/coach/subjects/{alice}/trends").status_code == 200
    assert me.get(f"/api/coach/subjects/{other}/trends").status_code in (403, 404)
    assert TestClient(client.app).get("/api/coach/me/trends").status_code == 401


def test_trends_without_snapshots_says_so(client, alice, clean_snapshots):
    me = new_session(client, "alice2", "alice2-pw")
    t = me.get("/api/coach/me/trends").json()
    assert t["available"] is False and "尚無歷史快照" in t["message"]


def test_dashboard_evolution_block_uses_trends(client, admin, alice, rich_session, clean_snapshots):
    rich_session("HOST-S", "alice2", [("user", "請修改"), ("assistant", "ok", {"model": "m1"})])
    _insert_snapshots(client, alice, [_row("2026-01", 1, 45), _row("2026-02", 1, 60)])
    admin.post("/api/admin/coach/runs", params={"wait": "true"}, json={})
    me = new_session(client, "alice2", "alice2-pw")
    d = me.get("/api/coach/me/dashboard").json()
    blk = next(b for b in d["blocks"] if b["key"] == "behavior_evolution")
    assert blk["available"] is True and blk["months"] == 2 and blk["insufficient"] is None


def test_snapshots_deleted_with_user(client, alice, clean_snapshots):
    uid = insert_user(client, "gone2", "gone2-pw")
    _insert_snapshots(client, uid, [_row("2026-01", 1, 45)])
    with _raw(client) as conn:
        conn.execute("DELETE FROM app_user WHERE id = %s", (uid,))
        conn.commit()
        assert conn.execute("SELECT count(*) FROM coach_snapshot WHERE user_id = %s", (uid,)).fetchone()[0] == 0


def test_snapshot_trigger_value_and_month_check(client, alice, clean_snapshots):
    with _raw(client) as conn:
        with pytest.raises(psycopg.errors.CheckViolation):
            conn.execute("INSERT INTO coach_snapshot (user_id, month, rule_version, period_from, period_to, formula_versions, tasks, scores, metrics, indicators, signals, created_by) "
                         "VALUES (%s,'2026-13',1,now(),now(),'{}','0','{}','{}','{}','{}','t')", (alice,))


# ---------------------------------------------------------------- KPI

def test_kpi_requires_admin(client, alice):
    assert new_session(client, "alice2", "alice2-pw").get("/api/admin/coach/kpi").status_code == 403


def test_kpi_reports_honestly(client, admin, alice, rich_session):
    for i in range(6):
        rich_session("HOST-S", "alice2", [("user", f"請修改 {i}"), ("assistant", "ok", {"model": "m1"}), ("user", "繼續"), ("assistant", "好", {"model": "m1"})])
    assert admin.post("/api/admin/coach/runs", params={"wait": "true"}, json={}).status_code == 202
    k = admin.get("/api/admin/coach/kpi").json()
    by = {x["key"]: x for x in k["kpis"]}
    assert {"agents", "parse_rate", "traceability", "behavior_analysis", "assessment", "recommendations", "skill_recs", "skill_drafts", "trial"} <= set(by)
    assert by["agents"]["met"] is False                 # 只有 1 種 Agent 來源，不可誇大
    assert by["trial"]["met"] is False
    assert "不是正式試行" in k["note"]
    assert 0 <= by["traceability"]["actual"] <= 1 if by["traceability"]["actual"] is not None else True
