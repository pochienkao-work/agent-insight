"""協作總覽 AI 分析服務：每張卡片獨立呼叫、去識別、輸出不合格重試、單張／單人失敗不中斷、歷史版本、同時只有一個 run。LLM 一律使用假用戶端（不連網）。"""
from __future__ import annotations

import json

import pytest

from app.coach import ai_analysis, batch, reports
from app.coach.identity import subject_code
from app.coach.llm import LLMError, LLMResult
from app.coach.llm.prompts import COLLAB_CARD_NAMES, COLLAB_CARDS
from tests.conftest import insert_user
from tests.test_coach_llm import _enable_llm, _rows, _run, admin, people, planning_session  # noqa: F401  (fixtures)


def _points(card, n=3):
    return {"points": [f"觀察到 {card} 的第 {i} 點，數值 0.{i}" for i in range(n)]}


class FakeLLM:
    """每次呼叫對應一張卡片（payload['card']）。script：依序回應（dict／str／Exception），用完回合格輸出；by_card：指定某張卡片的固定輸出。"""

    provider, model = "fake", "fake-model"

    def __init__(self, script=None, *, fail_users=None, by_card=None):
        self.calls: list[dict] = []
        self.max_tokens: list[int] = []
        self.script = list(script or [])
        self.fail_users = fail_users or set()
        self.by_card = by_card or {}

    def complete(self, system, user, *, max_tokens):
        payload, _ = json.JSONDecoder().raw_decode(user)   # 重試時 user 後面會附上提醒文字
        if "subject" not in payload:          # 批次內其他 LLM 用途（任務分類等）：視為不可用，退回規則
            raise LLMError("非協作總覽 AI 分析的用途")
        self.calls.append({"system": system, "user": user, "payload": payload})
        self.max_tokens.append(max_tokens)
        if payload["subject"] in self.fail_users:
            raise LLMError("模擬連線失敗")
        if self.script:
            r = self.script.pop(0)
            if isinstance(r, Exception):
                raise r
            return LLMResult(r if isinstance(r, str) else json.dumps(r, ensure_ascii=False), 100, 50)
        out = self.by_card.get(payload["card"]) or _points(payload["card"])
        return LLMResult(json.dumps(out, ensure_ascii=False), 100, 50)


@pytest.fixture()
def fake(monkeypatch):
    f = FakeLLM()
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    return f


@pytest.fixture()
def scored(monkeypatch):
    """測試資料量太小時所有卡片都會是『資料不足』；此 fixture 讓協作總覽、Thinking、Working、Agent Collaboration 有分數（其餘維持原樣）。"""
    real = reports.dashboard_from_report

    def with_scores(c):
        d = real(c)
        for b in d["blocks"]:
            if b["key"] == "collaboration_score":
                b["overall"] = 61.5
            elif b["key"] in ("thinking", "working", "agent_collaboration"):
                b["score"] = 55.0
        return d

    monkeypatch.setattr(reports, "dashboard_from_report", with_scores)


def _prepare(admin):
    _run(admin)          # 先以規則跑分析批次（LLM 尚未啟用），再啟用 LLM 供 AI 分析使用
    _enable_llm(admin)


def _analysis_rows(client, user_id):
    return _rows(client, "SELECT card_key, status, error, content FROM coach_ai_analysis WHERE user_id = %s ORDER BY id", (user_id,))


def _nodata_user(client):
    """沒有任何（電腦, 帳號）對應的使用者：分析批次沒有他的任務。"""
    return insert_user(client, "nodata", "nodata-pw")


def _svc(client):
    return client.app.state.pools, client.app.state.settings


def test_unavailable_when_llm_disabled(client, admin, people):
    pools, settings = _svc(client)
    with pytest.raises(ai_analysis.LLMUnavailable):
        ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")
    assert _rows(client, "SELECT count(*) FROM coach_ai_run")[0][0] == 0


def test_cloud_not_allowed_is_unavailable(client, admin, people):
    tiers = {"local": {"base_url": "http://127.0.0.1:9", "model": "m"}, "cloud": {"base_url": "http://127.0.0.1:9", "model": "m"}}
    _enable_llm(admin, purposes={"collab_analysis": "cloud"}, tiers=tiers)
    pools, settings = _svc(client)
    with pytest.raises(ai_analysis.LLMUnavailable):
        ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")


def test_each_card_is_a_separate_call_with_only_its_own_data_and_no_identity(client, admin, people, planning_session, scored, fake):
    _prepare(admin)
    pools, settings = _svc(client)
    run = ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")
    assert run["status"] == "succeeded" and (run["total"], run["succeeded"], run["failed"]) == (1, 1, 0), (run, _analysis_rows(client, people["alice"])[:1])
    assert len(fake.calls) == 6                                       # 六張卡片各一次
    assert [c["payload"]["card"] for c in fake.calls] == list(COLLAB_CARDS)
    for c in fake.calls:
        for forbidden in ("alice", "Alice", "HOST-A", "admin"):       # 姓名、帳號、電腦名稱都不得送出
            assert forbidden not in c["user"]
        assert c["payload"]["subject"].startswith("U-")               # 只以 subjectCode 標識
        assert set(c["payload"]) == {"subject", "period", "card", "insufficient", "data"}
        others = [n for k, names in COLLAB_CARD_NAMES.items() if k != c["payload"]["card"] for n in names]
        assert not any(n.lower() in c["user"].lower() for n in others)   # 這張卡片的輸入不含他卡的名稱
    assert all(m >= ai_analysis.MIN_OUTPUT_TOKENS for m in fake.max_tokens)
    rows = _analysis_rows(client, people["alice"])
    assert [r[0] for r in rows] == list(COLLAB_CARDS) and all(r[1] == "ok" for r in rows)
    assert rows[0][3]["points"] and set(rows[0][3]) == {"points"}     # 只存意見
    dump = json.dumps([list(map(str, r)) for r in _rows(client, "SELECT * FROM coach_ai_analysis")]) + json.dumps([list(map(str, r)) for r in _rows(client, "SELECT * FROM coach_llm_call")])
    assert not any(c["user"] in dump for c in fake.calls)             # 輸入內容沒有被存進任何資料表


def test_name_and_account_are_masked_if_they_leak_into_card_content(client, admin, people, planning_session, scored, fake, monkeypatch):
    _prepare(admin)
    pools, settings = _svc(client)
    real = reports.dashboard_from_report

    def leaky(c):
        d = real(c)
        d["blocks"][0]["workMode"] = {"label": "Alice 在 HOST-A 工作"}   # 模擬姓名／帳號意外混進卡片內容
        return d

    monkeypatch.setattr(reports, "dashboard_from_report", leaky)
    inp = ai_analysis.build_input(pools, settings, people["alice"])
    text = "".join(inp["payloads"].values())
    assert "alice" not in text.lower()
    assert ai_analysis.MASK in inp["payloads"]["collaboration_score"]


def test_invalid_card_output_is_retried_once_with_a_hint_then_succeeds(client, admin, people, planning_session, scored, monkeypatch):
    f = FakeLLM(script=["這不是 JSON"])
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    _prepare(admin)
    pools, settings = _svc(client)
    run = ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")
    assert run["status"] == "succeeded" and len(f.calls) == 7        # 第一張重試一次，共 7 次
    assert f.calls[0]["payload"]["card"] == f.calls[1]["payload"]["card"] == COLLAB_CARDS[0]
    assert ai_analysis.RETRY_HINT not in f.calls[0]["user"] and f.calls[1]["user"].endswith(ai_analysis.RETRY_HINT)
    assert f.calls[0]["user"] != f.calls[1]["user"]                  # 溫度 0：輸入相同就會得到相同輸出，重試必須帶不同輸入
    assert [r[1] for r in _analysis_rows(client, people["alice"])] == ["ok"] * 6


def test_one_card_failing_does_not_affect_the_other_cards(client, admin, people, planning_session, scored, monkeypatch):
    f = FakeLLM(script=["壞", "壞"])                                   # 第一張卡片兩次都不合格
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    _prepare(admin)
    pools, settings = _svc(client)
    run = ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")
    assert run["status"] == "failed" and (run["succeeded"], run["failed"]) == (0, 1)     # 六張都成功才算該使用者成功
    rows = {r[0]: r for r in _analysis_rows(client, people["alice"])}
    assert rows[COLLAB_CARDS[0]][1] == "failed" and rows[COLLAB_CARDS[0]][2].startswith(ai_analysis.REASON_LLM_FAILED) and "輸出不合格" in rows[COLLAB_CARDS[0]][2]
    assert all(rows[k][1] == "ok" for k in COLLAB_CARDS[1:])          # 其他五張卡片照常產生
    assert len(f.calls) == 7
    latest = ai_analysis.latest_for_user(pools, people["alice"])["cards"]
    assert latest[COLLAB_CARDS[0]]["state"] == "failed" and latest[COLLAB_CARDS[1]]["state"] == "ok"


def test_all_cards_invalid_records_all_failed_and_continues_with_others(client, admin, people, planning_session, scored, monkeypatch):
    f = FakeLLM(script=["壞"] * 12)
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    _prepare(admin)
    pools, settings = _svc(client)
    nodata = _nodata_user(client)
    run = ai_analysis.run_analysis(pools, settings, [people["alice"], nodata], trigger="manual_all", triggered_by="admin")
    assert run["status"] == "failed" and run["total"] == 2 and run["failed"] == 2 and run["succeeded"] == 0
    a = _analysis_rows(client, people["alice"])
    assert len(a) == 6 and all(r[1] == "failed" and r[2].startswith(ai_analysis.REASON_LLM_FAILED) and r[3] is None for r in a)
    b = _analysis_rows(client, nodata)
    assert len(b) == 6 and b[0][2] == ai_analysis.REASON_NO_DATA
    assert len(f.calls) == 12                                          # 無資料的使用者不呼叫 LLM


def test_transport_error_stops_the_remaining_cards_instead_of_waiting_for_more_timeouts(client, admin, people, planning_session, scored, monkeypatch):
    f = FakeLLM(script=[LLMError("down"), LLMError("down")])
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    _prepare(admin)
    pools, settings = _svc(client)
    run = ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")
    assert run["status"] == "failed" and len(f.calls) == 2             # Gateway 內已重試一次（共 2 次）；其餘五張直接標記失敗、不再呼叫
    rows = _analysis_rows(client, people["alice"])
    assert len(rows) == 6 and all(r[1] == "failed" and r[2].endswith("down") for r in rows)


def test_one_user_failing_does_not_stop_the_next_user(client, admin, people, planning_session, scored, rich_session, monkeypatch):
    rich_session("HOST-B", "carol", [("user", "請先規劃一下，目標是效能"), ("assistant", "好的", {"model": "m1"}), ("user", "謝謝")], tools=[(2, "update_plan", None, None)])
    f = FakeLLM()
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    _prepare(admin)
    pools, settings = _svc(client)
    f.fail_users = {subject_code(settings.secret_key, people["alice"])}
    run = ai_analysis.run_analysis(pools, settings, [people["alice"], people["carol"]], trigger="manual_all", triggered_by="admin")
    assert run["status"] == "partial" and (run["succeeded"], run["failed"]) == (1, 1)
    assert all(r[1] == "failed" for r in _analysis_rows(client, people["alice"]))
    assert all(r[1] == "ok" for r in _analysis_rows(client, people["carol"]))


def test_history_accumulates_and_latest_is_returned(client, admin, people, planning_session, scored, fake):
    _prepare(admin)
    pools, settings = _svc(client)
    first = ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")
    rid = ai_analysis.create_run(pools, trigger="manual_selected", triggered_by="admin", scope={"userIds": [people["alice"]]}, total=1)
    second = ai_analysis.execute_run(pools, settings, rid, [people["alice"]])
    assert first["id"] != second["id"]
    assert _rows(client, "SELECT count(*) FROM coach_ai_analysis WHERE user_id = %s", (people["alice"],))[0][0] == 12  # 兩版、永不刪除
    latest = ai_analysis.latest_for_user(pools, people["alice"])
    assert latest["running"] is False and all(c["state"] == "ok" and c["runId"] == second["id"] for c in latest["cards"].values())


def test_latest_states_none_and_failed_reason(client, admin, people, planning_session, scored, fake):
    _prepare(admin)
    pools, settings = _svc(client)
    assert all(c["state"] == "none" and c["reason"] for c in ai_analysis.latest_for_user(pools, people["alice"])["cards"].values())
    nodata = _nodata_user(client)
    ai_analysis.run_analysis(pools, settings, [nodata], trigger="manual_all", triggered_by="admin")  # 無資料 → 失敗原因
    cards = ai_analysis.latest_for_user(pools, nodata)["cards"]
    assert all(c["state"] == "failed" and c["reason"] == ai_analysis.REASON_NO_DATA for c in cards.values())


def test_only_one_run_at_a_time_and_stale_runs_are_failed_on_restart(client, admin, people, planning_session, scored, fake):
    _prepare(admin)
    pools, settings = _svc(client)
    rid = ai_analysis.create_run(pools, trigger="manual_all", triggered_by="admin", scope={"all": True}, total=1)
    with pytest.raises(batch.RunInProgress):
        ai_analysis.create_run(pools, trigger="manual_all", triggered_by="admin", scope={"all": True}, total=1)
    cards = ai_analysis.latest_for_user(pools, people["alice"])["cards"]
    assert all(c["state"] == "running" for c in cards.values())     # 執行中且尚無結果 → 顯示分析中
    assert ai_analysis.fail_stale_runs(pools) == 1
    assert ai_analysis.get_run(pools, rid)["status"] == "failed"
    ai_analysis.create_run(pools, trigger="manual_all", triggered_by="admin", scope={"all": True}, total=1)  # 之後可再執行


def test_insufficient_flag_is_per_card(client, admin, people, planning_session, scored, fake):
    _prepare(admin)
    pools, settings = _svc(client)
    inp = ai_analysis.build_input(pools, settings, people["alice"])
    flags = {k: json.loads(v)["insufficient"] for k, v in inp["payloads"].items()}
    assert flags == {k: (k in inp["insufficient"]) for k in COLLAB_CARDS}
    assert flags["behavior_evolution"] is True and flags["thinking"] is False


def test_all_cards_insufficient_skips_the_llm_and_records_the_reason(client, admin, people, planning_session, fake):
    _prepare(admin)  # 不使用 scored：測試資料量小，六張卡片皆資料不足
    pools, settings = _svc(client)
    run = ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")
    assert run["status"] == "failed" and fake.calls == []
    assert all(c["state"] == "failed" and c["reason"] == ai_analysis.REASON_ALL_INSUFFICIENT for c in ai_analysis.latest_for_user(pools, people["alice"])["cards"].values())


def test_insufficient_card_accepts_a_short_opinion_without_affecting_others(client, admin, people, planning_session, scored, monkeypatch):
    f = FakeLLM(by_card={"behavior_evolution": {"points": ["資料不足：尚無月度快照。"]}})   # 資料不足的卡片只需 1 點
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    _prepare(admin)
    pools, settings = _svc(client)
    run = ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")
    assert run["status"] == "succeeded" and len(f.calls) == 6
    rows = {r[0]: r[3] for r in _analysis_rows(client, people["alice"])}
    assert len(rows["behavior_evolution"]["points"]) == 1 and len(rows["thinking"]["points"]) == 3


def test_truncated_output_is_reported_with_the_token_limit(client, admin, people, planning_session, scored, monkeypatch):
    """輸出到一半被截斷（tokens_out 達上限）時，失敗原因要明說，而不只是『輸出不是 JSON』。"""
    class Truncating(FakeLLM):
        def complete(self, system, user, *, max_tokens):
            self.calls.append({"user": user})
            return LLMResult('{"points": ["觀察到', 10, max_tokens)

    f = Truncating()
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    _prepare(admin)
    pools, settings = _svc(client)
    run = ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")
    assert run["status"] == "failed"
    reason = _analysis_rows(client, people["alice"])[0][2]
    assert "疑似被截斷" in reason and str(ai_analysis.MIN_OUTPUT_TOKENS) in reason


def test_run_failures_groups_failed_cards_per_user(client, admin, people, planning_session, scored, monkeypatch):
    f = FakeLLM(script=["壞", "壞"])
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: f)
    _prepare(admin)
    pools, settings = _svc(client)
    run = ai_analysis.run_analysis(pools, settings, [people["alice"]], trigger="manual_all", triggered_by="admin")
    d = ai_analysis.run_failures(pools, run["id"])
    assert len(d["failures"]) == 1 and d["failures"][0]["cards"] == [COLLAB_CARDS[0]]   # 只有第一張卡片失敗
    assert d["failures"][0]["reason"].startswith(ai_analysis.REASON_LLM_FAILED)
