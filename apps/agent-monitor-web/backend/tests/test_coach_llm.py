"""LLM 介面、設定、閘道（快取、驗證、稽核）與證據產生管線（含 LLM 不可用／失敗／幻覺的退回行為）。

LLM 一律使用 stub（不連網）。唯一的『真實 HTTP』測試是對本機臨時 http.server 驗證 OpenAICompatClient 的請求與錯誤處理。
"""
from __future__ import annotations

import json
import os
import threading
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
import pytest
from fastapi.testclient import TestClient

from app import security
from app.coach import batch
from app.coach.llm import Gateway, LLMError, LLMResult, OpenAICompatClient, validate_config
from app.coach.llm import prompts
from app.coach.llm.gateway import input_hash, parse_json_object
from tests.conftest import add_machine, insert_user, login

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD


# ---------------------------------------------------------------- 共用：stub 與資料

class Stub:
    """依 system prompt 判斷用途的假 LLM。calls 記錄呼叫，供檢查是否真的沒有再呼叫（快取）。"""

    provider = "stub"
    model = "stub-model"

    def __init__(self, *, fail=False, confirm=True, category="Debugging", hallucinate=False, garbage=False, rewrite=None, draft=None):
        self.fail, self.confirm, self.category, self.hallucinate, self.garbage = fail, confirm, category, hallucinate, garbage
        #: 建議改寫的回應（dict）；None＝回傳一段合格的改寫
        self.rewrite = rewrite
        #: SKILL.md 草稿改寫的回應內容；None＝在範本後加一行
        self.draft = draft
        self.calls: list[tuple[str, dict]] = []

    def complete(self, system, user, *, max_tokens):
        payload = json.loads(user)
        if "Agent Skill 撰寫助手" in system:
            self.calls.append(("skill_draft", payload))
            if self.fail:
                raise LLMError("模擬連線失敗")
            content = self.draft if self.draft is not None else payload["template"] + "\n- (refined by LLM)\n"
            return LLMResult(json.dumps({"content": content}, ensure_ascii=False), 300, 120)
        if "AI 協作教練" in system:
            self.calls.append(("recommend", payload))
            if self.fail:
                raise LLMError("模擬連線失敗")
            out = self.rewrite or {"judgement": "（LLM）較多任務直接進入執行，建議先確認範圍。", "action": "1. 先請 Agent 只輸出計畫。\n2. 確認後再執行。"}
            return LLMResult(json.dumps(out, ensure_ascii=False), 80, 30)
        if "逐一判斷是否真的符合" in system:
            purpose = "confirm"
        elif "判斷每個行為是否在其中出現" in system:
            purpose = "judge"
        else:
            purpose = "category"
        self.calls.append((purpose, payload))
        if self.fail:
            raise LLMError("模擬連線失敗")
        if self.garbage:
            return LLMResult("這不是 JSON")
        if purpose == "confirm":
            ids = [c["id"] for c in payload["candidates"]]
            if self.hallucinate:
                ids = [999999]
            res = [{"id": i, "confirmed": self.confirm, "confidence": 0.8, "observation": "使用者要求測試" if self.confirm else ""} for i in ids]
            return LLMResult(json.dumps({"results": res}, ensure_ascii=False), 100, 20)
        if purpose == "judge":
            first = payload["messages"][0]["id"]
            mid = 999999 if self.hallucinate else first
            res = [{"behavior": b["behavior"], "present": True, "confidence": 0.9, "message_id": mid, "observation": "觀察到使用者描述了目標"} for b in payload["behaviors"]]
            return LLMResult(json.dumps({"results": res}, ensure_ascii=False), 200, 40)
        return LLMResult(json.dumps({"category": self.category, "confidence": 0.9}), 50, 5)


@pytest.fixture()
def admin(client):
    c = TestClient(client.app)
    assert login(c, "admin", ADMIN_PW).status_code == 200
    return c


@pytest.fixture()
def people(client):
    ids = {}
    for name, host in (("alice", "HOST-A"), ("bob", "HOST-A"), ("carol", "HOST-B")):
        ids[name] = insert_user(client, name, f"{name}-pw")
        add_machine(client, ids[name], host, name)
    return ids


def _period():
    now = datetime.now(timezone.utc)
    return {"periodFrom": (now - timedelta(days=7)).isoformat(), "periodTo": (now + timedelta(days=1)).isoformat()}


def _run(admin):
    r = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json=_period())
    assert r.status_code == 202, r.text
    run = r.json()
    assert run["status"] == "succeeded", run
    return run


def _rows(client, sql, params=()):
    with client.app.state.pools.write.connection() as conn:
        return conn.execute(sql, params).fetchall()


def _enable_llm(admin, **over):
    body = {"enabled": True, "allowCloud": False, "tiers": {"local": {"base_url": "http://127.0.0.1:9", "model": "stub-model"}}, **over}
    r = admin.put("/api/admin/coach/llm", json=body)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture()
def stub(monkeypatch):
    s = Stub()
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda tier, cfg: s)
    return s


PLAN_TEXT = "請先規劃一下，我的目標是把報表速度提升，限制是不能改資料庫。完成後請跑測試"


@pytest.fixture()
def planning_session(rich_session, people):
    return rich_session(
        "HOST-A", "alice",
        [("user", PLAN_TEXT), ("assistant", "好的，以下是實作計畫：1. 分析 2. 修改", {"model": "m1"}), ("assistant", "pytest: 12 passed", {"model": "m1"}), ("user", "謝謝，沒問題")],
        tools=[(2, "update_plan", None, None), (3, "Bash", None, None), (3, "Edit", "/a.py", None)],
    )


# ---------------------------------------------------------------- 設定驗證

def test_config_defaults_everything_off(client, admin):
    v = admin.get("/api/admin/coach/llm").json()
    assert v["enabled"] is False and v["allowCloud"] is False
    assert not any(v["availability"].values())
    assert v["purposes"]["behavior_judge"] == "local" and v["purposes"]["skill_draft"] == "cloud"


def test_config_rejects_sensitive_purpose_on_cloud_and_secrets_in_env_field():
    with pytest.raises(ValueError, match="不可設為雲端"):
        validate_config({"purposes": {"behavior_judge": "cloud"}})
    with pytest.raises(ValueError, match="環境變數名稱"):
        validate_config({"tiers": {"local": {"api_key_env": "sk-abcdef1234567890"}}})
    with pytest.raises(ValueError, match="http"):
        validate_config({"tiers": {"local": {"base_url": "ftp://x"}}})
    with pytest.raises(ValueError, match="base_url 與 model"):
        validate_config({"enabled": True})
    with pytest.raises(ValueError, match="timeout_s"):
        validate_config({"tiers": {"local": {"base_url": "http://x", "model": "m", "timeout_s": 0}}})
    ok = validate_config({"enabled": True, "tiers": {"local": {"base_url": "http://x/", "model": " m ", "api_key_env": "MY_KEY"}}})
    assert ok["tiers"]["local"]["base_url"] == "http://x" and ok["tiers"]["local"]["model"] == "m"


def test_cloud_is_unavailable_unless_explicitly_allowed_and_never_for_sensitive_purposes(client, admin):
    v = _enable_llm(admin, tiers={"local": {"base_url": "http://127.0.0.1:9", "model": "m"}, "cloud": {"base_url": "https://api.example.com/v1", "model": "big"}})
    assert v["availability"]["behavior_judge"] is True and v["availability"]["skill_draft"] is False  # 雲端未允許
    v = _enable_llm(admin, allowCloud=True, tiers={"local": {"base_url": "http://127.0.0.1:9", "model": "m"}, "cloud": {"base_url": "https://api.example.com/v1", "model": "big"}})
    assert v["availability"]["skill_draft"] is True and v["availability"]["recommendation"] is True
    r = admin.put("/api/admin/coach/llm", json={"enabled": True, "allowCloud": True, "purposes": {"task_category": "cloud"}, "tiers": {}})
    assert r.status_code == 400 and "不可設為雲端" in r.json()["detail"]


def test_llm_endpoints_require_admin_and_are_audited(client, admin):
    insert_user(client, "alice", "alice-pw")
    calls = [("get", "/api/admin/coach/llm", None), ("put", "/api/admin/coach/llm", {"enabled": False}), ("get", "/api/admin/coach/llm/calls", None),
             ("get", "/api/admin/coach/evidence-summary", None), ("get", "/api/admin/coach/rule-sets/1", None),
             ("post", "/api/admin/coach/rule-sets", {}), ("post", "/api/admin/coach/rule-sets/1/activate", None)]
    anon = TestClient(client.app)
    for m, u, b in calls:
        assert getattr(anon, m)(u, **({"json": b} if b is not None else {})).status_code == 401, (m, u)
    login(client, "alice", "alice-pw")
    for m, u, b in calls:
        assert getattr(client, m)(u, **({"json": b} if b is not None else {})).status_code == 403, (m, u)
    _enable_llm(admin)
    e = [x for x in admin.get("/api/admin/coach/access-log", params={"action": "llm.update"}).json()]
    assert len(e) == 1 and e[0]["detail"]["enabled"] == {"from": False, "to": True}
    assert "api_key" not in json.dumps(e) and "password" not in json.dumps(e)


# ---------------------------------------------------------------- 閘道（快取、驗證、稽核）

def _gateway(client, stub, **kw):
    from app.coach.llm.config import load_config

    cfg = load_config(client.app.state.pools)
    return Gateway(client.app.state.pools, config=cfg, client_factory=lambda t, c: stub, **kw)


def test_gateway_unavailable_when_disabled(client):
    gw = _gateway(client, Stub())
    assert gw.available("behavior_judge") is False
    assert gw.call_json("task_category", "v1", "s", "{}", prompts.validate_task_category) is None
    assert gw.stats["unavailable"] == 1


def test_gateway_caches_by_input_prompt_version_and_model(client, admin):
    _enable_llm(admin)
    s = Stub()
    gw = _gateway(client, s)
    user = json.dumps({"user_snippets": ["x"], "tools": []})
    a = gw.call_json("task_category", "task_category@v1", prompts.SYSTEM_TASK_CATEGORY, user, prompts.validate_task_category)
    b = gw.call_json("task_category", "task_category@v1", prompts.SYSTEM_TASK_CATEGORY, user, prompts.validate_task_category)
    assert a is not None and a == b and len(s.calls) == 1 and gw.stats["cache_hits"] == 1
    gw.call_json("task_category", "task_category@v2", prompts.SYSTEM_TASK_CATEGORY, user, prompts.validate_task_category)  # 換提示版本 → 不用舊快取
    assert len(s.calls) == 2


def test_gateway_stores_hash_and_structured_output_but_never_the_input(client, admin):
    _enable_llm(admin)
    secret = "TOP-SECRET-SNIPPET-777"
    user = json.dumps({"user_snippets": [secret], "tools": []})
    _gateway(client, Stub()).call_json("task_category", "task_category@v1", prompts.SYSTEM_TASK_CATEGORY, user, prompts.validate_task_category)
    row = _rows(client, "SELECT input_hash, output, error, purpose, tier, provider, model FROM coach_llm_call")[0]
    assert row[0] == input_hash("task_category", "task_category@v1", "stub-model", prompts.SYSTEM_TASK_CATEGORY, user)
    dumped = json.dumps([str(x) for x in row], ensure_ascii=False)
    assert secret not in dumped and row[3] == "task_category" and row[4] == "local"


def test_gateway_retries_once_then_records_error_without_content(client, admin):
    _enable_llm(admin)
    s = Stub(fail=True)
    gw = _gateway(client, s)
    assert gw.call_json("task_category", "task_category@v1", "sys", "{}", prompts.validate_task_category) is None
    assert len(s.calls) == 2  # 重試一次
    row = _rows(client, "SELECT status, error FROM coach_llm_call")[0]
    assert row == ("error", "模擬連線失敗")


def test_gateway_invalid_output_is_recorded_and_not_cached(client, admin):
    _enable_llm(admin)
    s = Stub(garbage=True)
    gw = _gateway(client, s)
    assert gw.call_json("task_category", "task_category@v1", "sys", "{}", prompts.validate_task_category) is None
    assert gw.call_json("task_category", "task_category@v1", "sys", "{}", prompts.validate_task_category) is None
    assert len(s.calls) == 2  # 無效結果不進快取，下次會再試
    assert [r[0] for r in _rows(client, "SELECT status FROM coach_llm_call ORDER BY id")] == ["invalid", "invalid"]


def test_parse_json_object_tolerates_fences_and_wrapping_text():
    assert parse_json_object('```json\n{"a": 1}\n```') == {"a": 1}
    assert parse_json_object('好的，結果如下：{"a": 1} 以上') == {"a": 1}
    with pytest.raises(ValueError):
        parse_json_object("[1,2]")
    with pytest.raises(ValueError):
        parse_json_object("沒有 json")


def test_validators_drop_hallucinated_ids_and_normalize_observation():
    v = prompts.validate_behavior_confirm({1, 2})
    out = v({"results": [{"id": 1, "confirmed": True, "confidence": 0.7, "observation": "使用者要求測試"}, {"id": 99, "confirmed": True, "confidence": 0.9, "observation": "x"}]})
    assert [r["id"] for r in out["results"]] == [1] and out["results"][0]["observation"].startswith("觀察到")
    with pytest.raises(ValueError):
        v({"results": [{"id": 1, "confirmed": "yes", "confidence": 0.7, "observation": "x"}]})
    with pytest.raises(ValueError):
        v({"results": [{"id": 1, "confirmed": True, "confidence": 1.5, "observation": "x"}]})
    j = prompts.validate_behavior_judge({"problem_definition"}, {5})
    out = j({"results": [
        {"behavior": "problem_definition", "present": True, "confidence": 0.8, "message_id": 5, "observation": "觀察到目標"},
        {"behavior": "problem_definition", "present": True, "confidence": 0.8, "message_id": 5, "observation": "重複"},  # 同行為只留一筆
        {"behavior": "unknown", "present": True, "confidence": 0.8, "message_id": 5, "observation": "x"},               # 未知行為
        {"behavior": "problem_definition", "present": False, "confidence": 0.8, "message_id": 5, "observation": "x"},
    ]})
    assert len(out["results"]) == 1
    out = j({"results": [{"behavior": "problem_definition", "present": True, "confidence": 0.8, "message_id": 77, "observation": "x"}]})
    assert out["results"] == []  # 沒有有效來源參照 → 丟棄
    with pytest.raises(ValueError):
        prompts.validate_task_category({"category": "Cooking", "confidence": 0.5})


# ---------------------------------------------------------------- OpenAI 相容用戶端（本機臨時伺服器）

class _Handler(BaseHTTPRequestHandler):
    seen: list = []
    mode = "ok"

    def do_POST(self):  # noqa: N802
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        _Handler.seen.append({"path": self.path, "auth": self.headers.get("Authorization"), "body": body})
        if _Handler.mode == "500":
            self.send_response(500)
            self.end_headers()
            self.wfile.write(b"secret internal error text")
            return
        payload = b"not json" if _Handler.mode == "garbage" else json.dumps(
            {"choices": [{"message": {"content": '{"category":"Coding","confidence":0.7}'}}], "usage": {"prompt_tokens": 11, "completion_tokens": 3}}
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *a):  # 靜音
        pass


@pytest.fixture()
def http_stub():
    _Handler.seen, _Handler.mode = [], "ok"
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{srv.server_address[1]}/v1", _Handler
    srv.shutdown()


def test_openai_compat_client_request_shape_and_key_from_env(http_stub, monkeypatch):
    url, h = http_stub
    monkeypatch.setenv("COACH_TEST_KEY", "k-123")
    c = OpenAICompatClient(url, "my-model", "COACH_TEST_KEY", 5)
    r = c.complete("SYS", "USER", max_tokens=123)
    assert r.text.startswith("{") and (r.tokens_in, r.tokens_out) == (11, 3)
    seen = h.seen[0]
    assert seen["path"] == "/v1/chat/completions" and seen["auth"] == "Bearer k-123"
    assert seen["body"]["model"] == "my-model" and seen["body"]["temperature"] == 0 and seen["body"]["max_tokens"] == 123
    assert seen["body"]["messages"][0] == {"role": "system", "content": "SYS"}


def test_openai_compat_client_errors_do_not_leak_response_text(http_stub):
    url, h = http_stub
    c = OpenAICompatClient(url, "m", "", 5)
    h.mode = "500"
    with pytest.raises(LLMError) as e:
        c.complete("s", "u", max_tokens=10)
    assert str(e.value) == "HTTP 500" and "secret" not in str(e.value)
    h.mode = "garbage"
    with pytest.raises(LLMError, match="JSON"):
        c.complete("s", "u", max_tokens=10)
    with pytest.raises(LLMError, match="連線失敗"):
        OpenAICompatClient("http://127.0.0.1:9", "m", "", 1).complete("s", "u", max_tokens=10)
    with pytest.raises(LLMError, match="http"):
        OpenAICompatClient("file:///etc/passwd", "m")


# ---------------------------------------------------------------- 管線：LLM 停用（預設）＝規則後備

def test_default_pipeline_without_llm_uses_rules_and_marks_fallback(client, admin, people, planning_session):
    run = _run(admin)
    assert not run["stats"]["llm"].get("calls") and not run["stats"]["llm"].get("errors")  # 完全沒呼叫 LLM
    assert _rows(client, "SELECT count(*) FROM coach_llm_call")[0][0] == 0
    ev = {(r[0], r[1]): r for r in _rows(client, "SELECT behavior, detector, confidence, rule_key FROM coach_evidence WHERE session_id = %s", (planning_session,))}
    assert ("task_planning", "rule") in ev and ("skill_invocation", "rule") not in ev  # 這個 session 沒有 Skill
    assert {d for (_, d) in ev} == {"rule"}  # 只有規則證據
    # 文字類（B 層後備）信心 ≤ 0.4；事實類（update_plan 工具）維持 0.8
    text_conf = [float(r[2]) for (b, _), r in ev.items() if r[3] in ("plan.user", "plan.assistant")]
    assert text_conf and max(text_conf) <= 0.4
    tool = _rows(client, "SELECT confidence FROM coach_evidence WHERE session_id = %s AND rule_key = 'plan.tool'", (planning_session,))
    assert float(tool[0][0]) == 0.8
    # Verification 上限 0.6
    assert all(float(r[0]) <= 0.6 for r in _rows(client, "SELECT confidence FROM coach_evidence WHERE behavior = 'result_verification'"))


def test_without_llm_coverage_marks_fallback_mode_and_unavailable_c_rules(client, admin, people, planning_session):
    run = _run(admin)
    cov = {
        r[0]: (r[1], r[2], r[3])
        for r in _rows(
            client,
            "SELECT behavior, effective_mode, evaluated_sessions, total_sessions FROM coach_coverage WHERE run_id = %s AND user_id = %s AND source = 'claude-code'",
            (run["id"], people["alice"]),
        )
    }
    assert cov["skill_invocation"][0] == "rule" and cov["skill_invocation"][1] >= 1
    assert cov["task_planning"][0] in ("rule_fallback", "mixed") and cov["problem_definition"][0] in ("rule_fallback", "mixed")
    assert cov["problem_definition"][1] >= 1
    # 評估數不會超過總任務數
    assert all(e <= t for (_, e, t) in cov.values())


def test_every_stored_evidence_has_reference_and_observation_phrase(client, admin, people, planning_session):
    _run(admin)
    rows = _rows(client, "SELECT evidence_type, message_id, tool_use_id, observation, confidence FROM coach_evidence")
    assert rows
    for et, mid, tu, obs, c in rows:
        assert mid is not None or tu is not None or et == "session_pattern"
        assert obs.startswith("觀察到") and 0 <= float(c) <= 1
    texts = " ".join(r[3] for r in rows)
    assert "報表速度" not in texts and "資料庫" not in texts  # 證據不複製對話內容


def test_db_rejects_evidence_without_reference(client, admin, people):
    run = _run(admin)
    with pytest.raises(psycopg.errors.CheckViolation):
        with client.app.state.pools.write.connection() as conn:
            conn.execute(
                "INSERT INTO coach_evidence (run_id, user_id, source, session_id, evidence_type, behavior, observation, confidence, detector) "
                "VALUES (%s,%s,'claude-code','s','user_text','task_planning','觀察到x',0.5,'rule')",
                (run["id"], people["alice"]),
            )


# ---------------------------------------------------------------- 管線：LLM 啟用（stub）

def test_pipeline_with_llm_confirms_candidates_and_judges_semantic_behaviors(client, admin, people, planning_session, stub):
    _enable_llm(admin)
    run = _run(admin)
    ev = _rows(client, "SELECT behavior, detector, confidence, rule_key, llm_call_id, observation FROM coach_evidence WHERE session_id = %s", (planning_session,))
    by = {(b, d): (c, rk, lc, o) for b, d, c, rk, lc, o in ev}
    # B 層：規則候選經 LLM 確認 → rule+llm，信心 = (0.5 + 0.8) / 2 = 0.65
    c, rk, lc, o = by[("task_planning", "rule+llm")]
    assert float(c) == 0.65 and lc is not None and o.startswith("觀察到")
    # Verification：混合值 (0.5+0.8)/2 = 0.65 → 被上限 0.6 截斷
    assert float(by[("result_verification", "rule+llm")][0]) == 0.6
    # C 層：LLM 判讀，信心 0.9 × 0.8 = 0.72，來源參照為第一則使用者訊息
    c, rk, lc, o = by[("problem_definition", "llm")]
    assert float(c) == 0.72 and rk is None and lc is not None
    # A 層：事實類仍是規則
    assert ("agent_model_selection", "rule") in by
    # 事實類的 B 層工具證據不經 LLM
    assert ("task_planning", "rule") in by
    # 任務分類
    cat = _rows(client, "SELECT task_category, category_confidence FROM coach_task WHERE session_id = %s", (planning_session,))[0]
    assert cat[0] == "Debugging" and float(cat[1]) == 0.81  # min(0.85, 0.9 × 0.9)
    # 稽核與用量
    assert run["stats"]["llm"]["calls"] >= 3 and run["stats"]["llm"]["tokens_in"] > 0
    calls = _rows(client, "SELECT purpose, status, run_id FROM coach_llm_call")
    assert {p for p, s, r in calls} >= {"task_category", "behavior_confirm", "behavior_judge"} and all(s == "ok" for _, s, _ in calls)
    # 沒有任何送出的內容被存到資料庫
    assert "報表速度" not in json.dumps([str(r) for r in _rows(client, "SELECT * FROM coach_llm_call")], ensure_ascii=False)


def test_llm_prompts_only_contain_masked_snippets_within_limits(client, admin, people, planning_session, stub):
    _enable_llm(admin)
    _run(admin)
    confirm = [p for k, p in stub.calls if k == "confirm"]
    judge = [p for k, p in stub.calls if k == "judge"]
    assert confirm and judge
    for p in confirm:
        assert len(p["candidates"]) <= 5 and all(len(c["text"]) <= 300 for c in p["candidates"])
        assert set(p) == {"behavior", "definition", "candidates"}
    for p in judge:
        assert len(p["messages"]) <= 6 and all(len(m["text"]) <= 400 for m in p["messages"])
        assert set(p) == {"behaviors", "messages"}  # 沒有使用者帳號、電腦名稱等識別資訊
    assert "alice" not in json.dumps(stub.calls, ensure_ascii=False).lower().replace("alice 想問", "")


def test_rerun_with_llm_is_reproducible_and_uses_cache_only(client, admin, people, planning_session, stub):
    _enable_llm(admin)
    first = _run(admin)

    def snap(rid):
        return _rows(
            client,
            "SELECT user_id, source, session_id, behavior, detector, rule_key, message_id, tool_use_id, observation, confidence FROM coach_evidence "
            "WHERE run_id = %s ORDER BY user_id, source, session_id, behavior, detector, coalesce(rule_key,''), coalesce(message_id,0), coalesce(tool_use_id,'')",
            (rid,),
        )

    before, n_calls = snap(first["id"]), len(stub.calls)
    second = admin.post(f"/api/admin/coach/runs/{first['id']}/rerun", params={"wait": "true"}).json()
    assert second["status"] == "succeeded"
    assert snap(second["id"]) == before and before  # 逐列一致
    assert len(stub.calls) == n_calls  # 全部命中快取，沒有再呼叫 LLM
    assert second["stats"]["llm"].get("calls", 0) == 0 and second["stats"]["llm"]["cache_hits"] > 0
    assert _rows(client, "SELECT count(*) FROM coach_evidence WHERE run_id = %s", (first["id"],))[0][0] == 0  # 舊批次結果已被取代
    cats = _rows(client, "SELECT task_category FROM coach_task WHERE run_id = %s AND task_category IS NOT NULL", (second["id"],))
    assert cats


def test_llm_failure_falls_back_to_rules_and_run_still_succeeds(client, admin, people, planning_session, monkeypatch):
    _enable_llm(admin)
    broken = Stub(fail=True)
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda t, c: broken)
    run = _run(admin)
    assert run["stats"]["llmFailedSessions"] >= 1 and run["stats"]["llm"]["errors"] >= 1
    assert {r[0] for r in _rows(client, "SELECT DISTINCT detector FROM coach_evidence")} == {"rule"}
    assert {r[0] for r in _rows(client, "SELECT DISTINCT status FROM coach_llm_call")} == {"error"}
    texts = _rows(client, "SELECT confidence FROM coach_evidence WHERE rule_key IN ('plan.user','plan.assistant','verif.user_request')")
    assert texts and all(float(c[0]) <= 0.4 for c in texts)
    modes = {r[0] for r in _rows(client, "SELECT effective_mode FROM coach_coverage WHERE behavior IN ('task_planning','problem_definition') AND evaluated_sessions > 0")}
    assert "rule_fallback" in modes
    cat = _rows(client, "SELECT task_category, category_confidence FROM coach_task WHERE session_id = %s", (planning_session,))[0]
    assert cat[0] is not None and float(cat[1]) <= 0.4  # 規則粗分，低信心


def test_hallucinated_references_are_dropped(client, admin, people, planning_session, monkeypatch):
    _enable_llm(admin)
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda t, c: Stub(hallucinate=True))
    _run(admin)
    assert _rows(client, "SELECT count(*) FROM coach_evidence WHERE detector IN ('llm','rule+llm')")[0][0] == 0  # 編造的 id 全數丟棄
    assert _rows(client, "SELECT count(*) FROM coach_evidence WHERE message_id = 999999")[0][0] == 0


def test_llm_rejection_removes_text_candidates_but_keeps_fact_evidence(client, admin, people, planning_session, monkeypatch):
    _enable_llm(admin)
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda t, c: Stub(confirm=False))
    _run(admin)
    ev = {(b, rk) for b, rk in _rows(client, "SELECT behavior, rule_key FROM coach_evidence WHERE session_id = %s", (planning_session,))}
    assert ("task_planning", "plan.user") not in ev  # LLM 判定不成立 → 候選丟棄
    assert ("task_planning", "plan.tool") in ev        # 事實類不受影響


def test_unknown_llm_category_from_model_is_rejected_by_validator(client, admin, people, planning_session, monkeypatch):
    _enable_llm(admin)
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda t, c: Stub(category="Cooking"))
    _run(admin)
    cat = _rows(client, "SELECT task_category FROM coach_task WHERE session_id = %s", (planning_session,))[0][0]
    assert cat != "Cooking"  # 不合格的輸出 → 退回規則粗分
    assert _rows(client, "SELECT count(*) FROM coach_llm_call WHERE status = 'invalid' AND purpose = 'task_category'")[0][0] >= 1


# ---------------------------------------------------------------- 規則集版本與偵測模式

def test_rule_set_detail_lists_modes_and_rules(client, admin):
    active = next(r for r in admin.get("/api/admin/coach/rule-sets").json() if r["isActive"])
    d = admin.get(f"/api/admin/coach/rule-sets/{active['id']}").json()
    assert d["hasBehaviorRules"] and len(d["behaviors"]) == 16
    by = {b["key"]: b for b in d["behaviors"]}
    assert by["skill_invocation"]["detectionMode"] == "rule" and by["result_verification"]["detectionMode"] == "rule_then_llm"
    assert by["problem_definition"]["detectionMode"] == "llm" and by["task_planning"]["rules"]
    assert admin.get("/api/admin/coach/rule-sets/99999").status_code == 404


def test_new_version_changes_modes_then_activation_changes_results(client, admin, people, planning_session):
    first = _run(admin)
    assert _rows(client, "SELECT count(*) FROM coach_evidence WHERE behavior = 'task_planning'")[0][0] > 0
    v = admin.post("/api/admin/coach/rule-sets", json={"name": "關閉規劃偵測", "modes": {"task_planning": "off"}, "params": {"min_tasks": 3}})
    assert v.status_code == 201
    nv = v.json()
    assert nv["isActive"] is False and nv["version"] > first["ruleVersion"] and nv["params"]["min_tasks"] == 3
    assert {b["key"]: b["detectionMode"] for b in nv["behaviors"]}["task_planning"] == "off"
    act = admin.post(f"/api/admin/coach/rule-sets/{nv['id']}/activate").json()
    assert act["isActive"] is True
    assert sum(1 for r in admin.get("/api/admin/coach/rule-sets").json() if r["isActive"]) == 1
    run2 = _run(admin)
    assert run2["ruleVersion"] == nv["version"]
    assert _rows(client, "SELECT count(*) FROM coach_evidence WHERE run_id = %s AND behavior = 'task_planning'", (run2["id"],))[0][0] == 0
    assert _rows(client, "SELECT count(*) FROM coach_evidence WHERE run_id = %s AND behavior = 'skill_invocation' OR run_id = %s AND behavior = 'agent_model_selection'", (run2["id"], run2["id"]))[0][0] > 0
    # 舊版本的批次與結果仍在（不同規則版本各自保留）
    assert admin.get(f"/api/admin/coach/runs/{first['id']}").json()["status"] == "succeeded"
    assert _rows(client, "SELECT count(*) FROM coach_evidence WHERE run_id = %s AND behavior = 'task_planning'", (first["id"],))[0][0] > 0
    actions = [e["action"] for e in admin.get("/api/admin/coach/access-log").json()]
    assert "ruleset.create" in actions and "ruleset.activate" in actions


def test_rule_set_validation(admin):
    assert admin.post("/api/admin/coach/rule-sets", json={"modes": {"nope": "rule"}}).status_code == 400
    assert admin.post("/api/admin/coach/rule-sets", json={"modes": {"task_planning": "magic"}}).status_code == 400
    assert admin.post("/api/admin/coach/rule-sets", json={"params": {"coverage_threshold": 1.5}}).status_code == 400
    assert admin.post("/api/admin/coach/rule-sets", json={"params": {"min_tasks": 0}}).status_code == 400
    assert admin.post("/api/admin/coach/rule-sets", json={"baseId": 99999}).status_code == 404
    assert admin.post("/api/admin/coach/rule-sets/99999/activate").status_code == 404


def test_used_rule_set_content_is_immutable_in_database(client, admin, people):
    run = _run(admin)
    with pytest.raises(psycopg.errors.IntegrityConstraintViolation, match="不可修改"):
        with client.app.state.pools.write.connection() as conn:
            conn.execute("UPDATE coach_rule_set SET params = '{}'::jsonb WHERE id = %s", (run["ruleSetId"],))
    with pytest.raises(psycopg.errors.IntegrityConstraintViolation):
        with client.app.state.pools.write.connection() as conn:
            conn.execute("UPDATE coach_rule_set SET rules = '{}'::jsonb WHERE id = %s", (run["ruleSetId"],))
    # 未被使用的版本可修改；啟用／停用旗標不受限制
    with client.app.state.pools.write.connection() as conn:
        rid = conn.execute("INSERT INTO coach_rule_set (version, name) VALUES (50, 'x') RETURNING id").fetchone()[0]
        conn.execute("UPDATE coach_rule_set SET params = '{\"a\":1}'::jsonb WHERE id = %s", (rid,))


def test_default_rule_set_is_seeded_once_and_not_overwritten(client):
    from app.coach import rules

    before = _rows(client, "SELECT count(*) FROM coach_rule_set")[0][0]
    assert rules.seed_default_rule_set(client.app.state.pools) is None  # 已有含行為規則的版本 → 不再新增
    assert _rows(client, "SELECT count(*) FROM coach_rule_set")[0][0] == before


# ---------------------------------------------------------------- 彙總

def test_evidence_summary_and_llm_calls_endpoints(client, admin, people, planning_session, stub):
    assert admin.get("/api/admin/coach/evidence-summary").json()["run"] is None
    _enable_llm(admin)
    _run(admin)
    s = admin.get("/api/admin/coach/evidence-summary").json()
    assert s["run"]["status"] == "succeeded"
    got = {(b["behavior"], b["detector"]): b for b in s["behaviors"]}
    assert got[("task_planning", "rule+llm")]["count"] >= 1 and 0 < got[("task_planning", "rule+llm")]["avgConfidence"] <= 1
    assert any(c["category"] == "Debugging" for c in s["categories"])
    assert "alice" not in json.dumps(s) and "U-" not in json.dumps(s)  # 彙總不含個人資料
    calls = admin.get("/api/admin/coach/llm/calls").json()
    assert calls and set(calls[0]) == {"id", "runId", "purpose", "tier", "provider", "model", "promptVersion", "status", "error", "tokensIn", "tokensOut", "latencyMs", "at"}
    v = admin.get("/api/admin/coach/llm").json()
    assert v["last24h"]["calls"] >= 3 and v["cachedResults"] >= 3



def test_parse_json_object_repairs_unescaped_inner_quotes_only():
    from app.coach.llm.gateway import parse_json_object

    bad = '{"cards": {"thinking": {"points": ["觀察到比率為 0.4，他說"很好"，建議持續", "第二點"]}}, "n": 1}'
    obj = parse_json_object(bad)
    assert obj["cards"]["thinking"]["points"][0] == '觀察到比率為 0.4，他說"很好"，建議持續'
    assert obj["cards"]["thinking"]["points"][1] == "第二點" and obj["n"] == 1
    # 合法 JSON 不受影響；含跳脫引號與冒號的字串也維持原狀
    ok = '{"a": "x\\"y: z", "b": ["1", "2"]}'
    assert parse_json_object(ok) == {"a": 'x"y: z', "b": ["1", "2"]}
    with pytest.raises(ValueError):
        parse_json_object('{"a": "未結束')
    with pytest.raises(ValueError):
        parse_json_object("完全不是 JSON")
