"""協作總覽 AI 分析的設定、提醒、自動觸發（隨批次／獨立排程）與手動觸發（全員／指定使用者／團隊）。LLM 一律使用假用戶端。"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from app.coach import ai_analysis, batch
from tests.conftest import insert_user
from tests.test_coach_ai_analysis import FakeLLM, _prepare, _rows, _svc, scored  # noqa: F401  (fixtures)
from tests.test_coach_llm import _enable_llm, admin, people, planning_session  # noqa: F401  (fixtures)


@pytest.fixture(autouse=True)
def sync(monkeypatch):
    monkeypatch.setattr(ai_analysis, "BACKGROUND", False)   # 測試中背景工作改為同步執行


@pytest.fixture()
def fake(monkeypatch):
    f = FakeLLM()
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    return f


def _local(settings, hour, minute=0, days=0):
    tz = ZoneInfo(settings.default_timezone)
    base = datetime.now(tz).replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=days)
    return (base + timedelta(hours=hour, minutes=minute)).astimezone(timezone.utc)


# ---------------------------------------------------------------- 設定與提醒

def test_settings_defaults_roundtrip_and_validation(client):
    pools, _ = _svc(client)
    batch.set_schedule(pools, True, 3, "t")
    d = ai_analysis.get_settings(pools)
    assert d == {"withBatch": False, "independent": {"enabled": False, "hour": 4}}   # 預設關閉；獨立排程預設為批次 +1 小時
    ai_analysis.set_settings(pools, True, True, 6, "t")
    assert ai_analysis.get_settings(pools) == {"withBatch": True, "independent": {"enabled": True, "hour": 6}}
    with pytest.raises(ValueError):
        ai_analysis.set_settings(pools, True, True, 24, "t")


@pytest.mark.parametrize("batch_hour,ind_hour,expect_warning", [(3, 4, False), (3, 5, False), (3, 3, True), (3, 2, True), (23, 23, True), (22, 23, False)])
def test_independent_schedule_earlier_than_batch_plus_one_hour_only_warns(batch_hour, ind_hour, expect_warning):
    w = ai_analysis.compute_warnings({"enabled": True, "hour": batch_hour}, {"withBatch": False, "independent": {"enabled": True, "hour": ind_hour}})
    assert bool(w) is expect_warning
    # 僅提醒：關閉獨立排程時不提醒
    assert ai_analysis.compute_warnings({"enabled": True, "hour": batch_hour}, {"withBatch": False, "independent": {"enabled": False, "hour": ind_hour}}) == []


def test_warns_when_daily_batch_is_disabled():
    w = ai_analysis.compute_warnings({"enabled": False, "hour": 3}, {"withBatch": True, "independent": {"enabled": True, "hour": 5}})
    assert len(w) == 2


def test_tier_is_stored_in_existing_llm_config_and_cloud_still_needs_allow_cloud(client, admin, people):
    pools, _ = _svc(client)
    _enable_llm(admin)
    assert ai_analysis.get_tier(pools) == "local"
    tiers = {"local": {"base_url": "http://127.0.0.1:9", "model": "m"}, "cloud": {"base_url": "http://127.0.0.1:9", "model": "m"}}
    _enable_llm(admin, tiers=tiers)
    ai_analysis.set_tier(pools, "cloud", "admin")
    assert ai_analysis.get_tier(pools) == "cloud" and ai_analysis.usable_tier(pools) is None      # allow_cloud 未開 → 不可用
    admin.put("/api/admin/coach/llm", json={"enabled": True, "allowCloud": True, "tiers": tiers, "purposes": {"collab_analysis": "cloud"}})
    assert ai_analysis.usable_tier(pools)[0] == "cloud"
    with pytest.raises(ValueError):
        ai_analysis.set_tier(pools, "other", "admin")


# ---------------------------------------------------------------- 隨每日批次自動執行

def test_with_batch_runs_after_successful_scheduled_batch_only(client, admin, people, planning_session, scored, fake):
    pools, settings = _svc(client)
    ai_analysis.set_settings(pools, True, False, 4, "t")
    ok = {"trigger": "schedule", "status": "succeeded"}
    assert ai_analysis.after_scheduled_batch(pools, settings, {"trigger": "manual", "status": "succeeded"}) is None   # 手動批次不觸發
    assert ai_analysis.after_scheduled_batch(pools, settings, {"trigger": "schedule", "status": "failed"}) is None    # 批次失敗不觸發
    assert _rows(client, "SELECT count(*) FROM coach_ai_run")[0][0] == 0
    from tests.test_coach_llm import _run
    _run(admin)
    _enable_llm(admin)
    rid = ai_analysis.after_scheduled_batch(pools, settings, ok)
    assert rid is not None
    run = ai_analysis.get_run(pools, rid)
    assert run["trigger"] == "with_batch" and run["triggeredBy"] == "system" and run["status"] in ("succeeded", "partial") and run["total"] >= 1


def test_with_batch_off_does_not_run(client, admin, people, planning_session, scored, fake):
    pools, settings = _svc(client)
    _prepare(admin)
    ai_analysis.set_settings(pools, False, False, 4, "t")
    assert ai_analysis.after_scheduled_batch(pools, settings, {"trigger": "schedule", "status": "succeeded"}) is None
    assert _rows(client, "SELECT count(*) FROM coach_ai_run")[0][0] == 0


def test_with_batch_when_llm_unavailable_leaves_a_failed_record_and_does_not_raise(client, admin, people):
    pools, settings = _svc(client)
    ai_analysis.set_settings(pools, True, False, 4, "t")   # LLM 未啟用
    assert ai_analysis.after_scheduled_batch(pools, settings, {"trigger": "schedule", "status": "succeeded"}) is None
    row = _rows(client, "SELECT trigger, status, error FROM coach_ai_run")[0]
    assert row[0] == "with_batch" and row[1] == "failed" and "不可用" in row[2]


def test_scheduled_batch_tick_triggers_ai_analysis_and_ai_failure_never_breaks_the_batch(client, admin, people, planning_session, scored, fake, monkeypatch):
    pools, settings = _svc(client)
    ai_analysis.set_settings(pools, True, False, 4, "t")
    batch.set_schedule(pools, True, 3, "t")
    _enable_llm(admin)
    monkeypatch.setattr(ai_analysis, "_start_auto", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    rid = batch.scheduled_tick(pools, settings, now=_local(settings, 4))
    assert rid is not None and batch.get_run(pools, rid)["status"] == "succeeded"   # AI 啟動失敗不影響批次


def test_scheduled_batch_tick_runs_ai_when_with_batch_enabled(client, admin, people, planning_session, scored, fake):
    pools, settings = _svc(client)
    ai_analysis.set_settings(pools, True, False, 4, "t")
    batch.set_schedule(pools, True, 3, "t")
    _enable_llm(admin)
    # 批次本身也會呼叫 LLM（task_category 等）：假用戶端對這些回合格以外的輸出會被退回規則，批次仍成功
    rid = batch.scheduled_tick(pools, settings, now=_local(settings, 4))
    assert batch.get_run(pools, rid)["status"] == "succeeded"
    assert _rows(client, "SELECT trigger FROM coach_ai_run") == [("with_batch",)]


# ---------------------------------------------------------------- 獨立排程

def test_independent_tick_time_conditions(client, admin, people, planning_session, scored, fake):
    pools, settings = _svc(client)
    _prepare(admin)
    ai_analysis.set_settings(pools, False, True, 5, "t")
    assert ai_analysis.ai_analysis_tick(pools, settings, now=_local(settings, 4, 59)) is None      # 時間未到
    rid = ai_analysis.ai_analysis_tick(pools, settings, now=_local(settings, 5, 1))
    assert rid is not None and ai_analysis.get_run(pools, rid)["trigger"] == "independent"
    assert ai_analysis.ai_analysis_tick(pools, settings, now=_local(settings, 6)) is None          # 今天已跑過
    assert ai_analysis.ai_analysis_tick(pools, settings, now=_local(settings, 5, 1, days=1)) is not None  # 隔天可再跑（明天的時間點）


def test_independent_tick_disabled_or_no_batch_or_batch_running(client, admin, people, planning_session, scored, fake):
    pools, settings = _svc(client)
    ai_analysis.set_settings(pools, False, False, 5, "t")
    assert ai_analysis.ai_analysis_tick(pools, settings, now=_local(settings, 9)) is None           # 關閉
    ai_analysis.set_settings(pools, False, True, 5, "t")
    assert ai_analysis.ai_analysis_tick(pools, settings, now=_local(settings, 9)) is None           # 還沒有成功批次
    from tests.test_coach_llm import _run
    _run(admin)
    _enable_llm(admin)
    with pools.write.connection() as conn:
        conn.execute("INSERT INTO coach_run (trigger, triggered_by, period_from, period_to, status, rule_set_id) "
                     "SELECT 'manual', 'x', now() - interval '1 day', now(), 'running', id FROM coach_rule_set LIMIT 1")
    assert ai_analysis.ai_analysis_tick(pools, settings, now=_local(settings, 9)) is None           # 批次執行中：等它結束
    with pools.write.connection() as conn:
        conn.execute("UPDATE coach_run SET status = 'failed' WHERE status = 'running'")
    assert ai_analysis.ai_analysis_tick(pools, settings, now=_local(settings, 9)) is not None


def test_independent_tick_failure_backoff(client, admin, people, planning_session, scored, fake):
    pools, settings = _svc(client)
    _prepare(admin)
    ai_analysis.set_settings(pools, False, True, 5, "t")
    now = _local(settings, 9)
    ai_analysis._record_skipped(pools, "independent", "system", {"all": True}, "測試失敗")

    def failed_at(t):
        with pools.write.connection() as conn:
            conn.execute("UPDATE coach_ai_run SET started_at = %s", (t,))

    failed_at(now - timedelta(minutes=10))
    assert ai_analysis.ai_analysis_tick(pools, settings, now=now) is None                           # 10 分鐘前剛失敗：退避
    failed_at(now - timedelta(minutes=ai_analysis.RETRY_MINUTES + 1))
    assert ai_analysis.ai_analysis_tick(pools, settings, now=now) is not None                       # 超過退避時間：重試


# ---------------------------------------------------------------- 手動觸發

def test_manual_all_and_selected_users(client, admin, people, planning_session, scored, fake):
    pools, settings = _svc(client)
    _prepare(admin)
    run = ai_analysis.trigger_manual(pools, settings, "admin", mode="all")
    assert run["trigger"] == "manual_all" and run["triggeredBy"] == "admin" and run["total"] >= 3 and run["status"] in ("succeeded", "partial")
    run = ai_analysis.trigger_manual(pools, settings, "admin", mode="selected", user_ids=[people["alice"], people["alice"]])
    assert run["trigger"] == "manual_selected" and run["scope"] == {"userIds": [people["alice"]]} and run["total"] == 1


def test_manual_selected_team_expands_current_members(client, admin, people, planning_session, scored, fake):
    pools, settings = _svc(client)
    _prepare(admin)
    team = admin.post("/api/admin/coach/teams", json={"name": "T1"}).json()["id"]
    assert admin.post(f"/api/admin/coach/teams/{team}/members", json={"userId": people["alice"]}).status_code == 201
    run = ai_analysis.trigger_manual(pools, settings, "admin", mode="selected", team_id=team)
    assert run["scope"] == {"teamId": team} and run["total"] == 1
    empty = admin.post("/api/admin/coach/teams", json={"name": "T2"}).json()["id"]
    with pytest.raises(ValueError):
        ai_analysis.trigger_manual(pools, settings, "admin", mode="selected", team_id=empty)        # 沒有成員
    with pytest.raises(batch.NotFound):
        ai_analysis.trigger_manual(pools, settings, "admin", mode="selected", team_id=999999)


def test_manual_validation_and_single_run(client, admin, people, planning_session, scored, fake):
    pools, settings = _svc(client)
    _prepare(admin)
    for kw in ({"mode": "selected"}, {"mode": "selected", "user_ids": [people["alice"]], "team_id": 1}, {"mode": "bogus"}):
        with pytest.raises(ValueError):
            ai_analysis.trigger_manual(pools, settings, "admin", **kw)
    with pytest.raises(batch.NotFound):
        ai_analysis.trigger_manual(pools, settings, "admin", mode="selected", user_ids=[999999])
    ai_analysis.create_run(pools, trigger="manual_all", triggered_by="x", scope={"all": True}, total=1)
    with pytest.raises(batch.RunInProgress):
        ai_analysis.trigger_manual(pools, settings, "admin", mode="all")


def test_scheduler_loop_calls_the_independent_ai_tick_and_survives_its_errors(client, monkeypatch):
    import asyncio

    pools, settings = _svc(client)
    calls = []

    def tick(p, s):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("boom")      # 單次例外不可讓排程迴圈結束

    monkeypatch.setattr(ai_analysis, "ai_analysis_tick", tick)
    monkeypatch.setattr(batch, "scheduled_tick", lambda p, s: None)

    async def go():
        task = asyncio.create_task(batch.scheduler_loop(pools, settings, interval_seconds=0.01))
        await asyncio.sleep(0.5)
        task.cancel()

    asyncio.run(go())
    assert len(calls) >= 2
