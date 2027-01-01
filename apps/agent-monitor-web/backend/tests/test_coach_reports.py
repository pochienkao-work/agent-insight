"""Dashboard 與報告（FR-401～405）：八大區塊、個人／團隊／組織報告、小樣本保護、可重現、匯出、權限。"""
from __future__ import annotations

import dataclasses
import json
from datetime import datetime, timedelta, timezone

import psycopg
import pytest
from fastapi.testclient import TestClient

from app import security
from app.coach import reports
from tests.conftest import add_machine, insert_user, login, new_session

ADMIN_PW = security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD
BLOCK_KEYS = ["collaboration_score", "thinking", "working", "agent_collaboration", "improvement_coach", "behavior_evolution", "evidence_explorer", "observability_coverage"]


@pytest.fixture()
def admin(client):
    c = TestClient(client.app)
    assert login(c, "admin", ADMIN_PW).status_code == 200
    return c


def _session(rich_session, host, osu, i, skill=False):
    tools = [(2, "Bash", None, None)] * 10 + ([(2, "Skill", None, "code-reviewer")] if skill else [])
    return rich_session(host, osu, [("user", f"請修改第 {i} 個頁面 SECRET-CONVERSATION"), ("assistant", "ok", {"model": "m1"}), ("user", "繼續"), ("assistant", "好", {"model": "m1"}),
                                    ("user", "再改"), ("assistant", "ok", {"model": "m1"}), ("user", "好了")], tools=tools)


@pytest.fixture()
def crew(client, rich_session):
    """alice、bob、carol 各有 6 個實質任務（皆對應電腦帳號）；dave 沒有任何對應。"""
    ids = {}
    for name, host in (("alice", "HOST-A"), ("bob", "HOST-A"), ("carol", "HOST-B"), ("dave", None)):
        ids[name] = insert_user(client, name, f"{name}-pw")
        if host:
            add_machine(client, ids[name], host, name)
    for name, host in (("alice", "HOST-A"), ("bob", "HOST-A"), ("carol", "HOST-B")):
        for i in range(6):
            _session(rich_session, host, name, i, skill=(name == "alice" and i < 3))
    return ids


def _run(admin):
    now = datetime.now(timezone.utc)
    r = admin.post("/api/admin/coach/runs", params={"wait": "true"}, json={"periodFrom": (now - timedelta(days=7)).isoformat(), "periodTo": (now + timedelta(days=1)).isoformat()})
    assert r.status_code == 202 and r.json()["status"] == "succeeded", r.text
    return r.json()


@pytest.fixture()
def ready(client, admin, crew, monkeypatch):
    from app.coach import batch
    from tests.test_coach_llm import Stub

    assert admin.put("/api/admin/coach/llm", json={"enabled": True, "tiers": {"local": {"base_url": "http://127.0.0.1:9", "model": "stub-model"}}}).status_code == 200
    monkeypatch.setattr(batch, "LLM_CLIENT_FACTORY", lambda t, c: Stub())
    return _run(admin)


def _team(admin, name, user_ids):
    tid = admin.post("/api/admin/coach/teams", json={"name": name}).json()["id"]
    for u in user_ids:
        assert admin.post(f"/api/admin/coach/teams/{tid}/members", json={"userId": u, "validFrom": "2026-01-01"}).status_code == 201
    return tid


# ---------------------------------------------------------------- 個人報告

def test_individual_report_has_all_sections_and_metadata(client, admin, ready, crew):
    ca = new_session(client, "alice", "alice-pw")
    meta = ca.post("/api/coach/me/reports")
    assert meta.status_code == 201
    rep = ca.get(f"/api/coach/reports/{meta.json()['id']}").json()
    c, m = rep["content"], rep["content"]["meta"]
    assert m["type"] == "individual" and m["generatedBy"] == "alice" and m["simulated"] is False and m["calibration"] == "uncalibrated"
    assert m["period"]["from"] and m["period"]["to"] and m["run"]["id"] == ready["id"] and m["ruleVersion"] == ready["ruleVersion"]
    assert set(m["formulaVersions"]) == {"score", "metric", "profile", "recommendation", "skill", "report"}
    assert "不得單獨作為考核" in m["disclaimer"] and "完全一致" in m["reproducibility"]
    assert c["hasData"] and c["subjectCode"].startswith("U-") and c["tasks"] >= 6
    assert [s["dimension"] for s in c["scores"]] == ["thinking", "working", "collaboration", "overall"]
    assert c["profile"]["maturity"] and c["profile"]["tendencies"] and c["metrics"] and c["coverage"]["sources"] and c["evolution"]["available"] is False
    assert c["recommendations"] and all(r["observation"] and r["judgement"] and r["action"] for r in c["recommendations"])
    assert c["plan"]["total"] >= 1 and c["evidence"]["total"] > 0
    dumped = json.dumps(rep, ensure_ascii=False)
    assert "SECRET-CONVERSATION" not in dumped                     # 報告不含對話內容
    assert "HOST-A" not in dumped                                   # 也不含電腦名稱
    assert dumped.count("alice") == dumped.count('"generatedBy": "alice"') + dumped.count('"generatedBy":"alice"')   # 帳號只出現在產製者欄位，其餘一律用代號


def test_report_is_reproducible_and_a_stable_snapshot(client, admin, ready, crew):
    ca = new_session(client, "alice", "alice-pw")
    r1 = ca.post("/api/coach/me/reports").json()
    r2 = ca.post("/api/coach/me/reports").json()
    assert r1["id"] != r2["id"] and r1["contentHash"] == r2["contentHash"]                # 同批次同對象 → 內容一致
    snap = ca.get(f"/api/coach/reports/{r1['id']}").json()["content"]
    admin.post(f"/api/admin/coach/runs/{ready['id']}/rerun", params={"wait": "true"})     # 批次被取代
    assert ca.get(f"/api/coach/reports/{r1['id']}").json()["content"] == snap             # 已產出的報告不變
    r3 = ca.post("/api/coach/me/reports").json()
    assert r3["runId"] != r1["runId"] and r3["contentHash"] != "" and r3["ruleVersion"] == r1["ruleVersion"]


def test_content_hash_ignores_only_generation_time():
    a = {"meta": {"generatedAt": "2026-01-01", "x": 1}, "v": 1}
    b = {"meta": {"generatedAt": "2027-12-31", "x": 1}, "v": 1}
    c = {"meta": {"generatedAt": "2026-01-01", "x": 2}, "v": 1}
    assert reports.content_hash(a) == reports.content_hash(b) and reports.content_hash(a) != reports.content_hash(c)


def test_simulated_data_is_labelled_everywhere(client, admin, ready, crew):
    client.app.state.settings = dataclasses.replace(client.app.state.settings, coach_simulated=True)
    ca = new_session(client, "alice", "alice-pw")
    rid = ca.post("/api/coach/me/reports").json()["id"]
    assert ca.get(f"/api/coach/reports/{rid}").json()["simulated"] is True
    assert "模擬資料" in ca.get(f"/api/coach/reports/{rid}/export?format=md").text and "模擬資料" in ca.get(f"/api/coach/reports/{rid}/export?format=html").text
    assert ca.get("/api/coach/me/dashboard").json()["meta"]["simulated"] is True


def test_report_for_user_without_data_or_without_run(client, admin, crew, ready):
    cd = new_session(client, "dave", "dave-pw")
    rep = cd.get(f"/api/coach/reports/{cd.post('/api/coach/me/reports').json()['id']}").json()["content"]
    assert rep["hasData"] is False and "沒有可分析的任務" in rep["note"] and rep["scores"] == []


def test_report_before_any_run(client, admin, crew):
    ca = new_session(client, "alice", "alice-pw")
    c = ca.get(f"/api/coach/reports/{ca.post('/api/coach/me/reports').json()['id']}").json()["content"]
    assert c["hasData"] is False and "尚未執行過分析批次" in c["note"] and c["meta"]["run"] is None


# ---------------------------------------------------------------- 匯出（FR-405）

def test_exports_are_complete_and_safe(client, admin, ready, crew):
    ca = new_session(client, "alice", "alice-pw")
    rid = ca.post("/api/coach/me/reports").json()["id"]
    j = ca.get(f"/api/coach/reports/{rid}/export?format=json")
    assert j.status_code == 200 and j.headers["content-type"].startswith("application/json") and 'filename="coach-report-individual-' in j.headers["content-disposition"]
    assert json.loads(j.text)["content"]["meta"]["type"] == "individual"
    md = ca.get(f"/api/coach/reports/{rid}/export?format=md")
    assert md.headers["content-type"].startswith("text/markdown") and md.headers["content-disposition"].endswith('.md"')
    for needle in ("# Agent Coaching 個人 報告", "資料期間", "公式版本", "不得單獨作為考核", "## 分數", "## 改善建議", "觀察事實", "分析判斷", "建議行動", "## 協作成熟度"):
        assert needle in md.text, needle
    h = ca.get(f"/api/coach/reports/{rid}/export?format=html")
    assert h.headers["content-type"].startswith("text/html") and "default-src 'none'" in h.headers["content-security-policy"] and h.headers["cache-control"] == "no-store"
    assert "<table>" in h.text and "@page{size:A4" in h.text and "<script" not in h.text
    assert ca.get(f"/api/coach/reports/{rid}/export?format=pdf").status_code == 422
    assert md.text == ca.get(f"/api/coach/reports/{rid}/export?format=md").text            # 同一份報告匯出內容一致


def test_html_export_escapes_untrusted_text(client, admin, ready, crew):
    tid = _team(admin, "<script>alert(1)</script>", [crew["alice"], crew["bob"], crew["carol"]])
    rid = admin.post("/api/admin/coach/reports", json={"type": "team", "teamId": tid}).json()["id"]
    body = admin.get(f"/api/coach/reports/{rid}/export?format=html").text
    assert "<script>alert(1)</script>" not in body and "&lt;script&gt;" in body


# ---------------------------------------------------------------- 權限與稽核

def test_report_permissions(client, admin, ready, crew):
    ca, cb = new_session(client, "alice", "alice-pw"), new_session(client, "bob", "bob-pw")
    rid = ca.post("/api/coach/me/reports").json()["id"]
    assert cb.get(f"/api/coach/reports/{rid}").status_code == 404 and cb.get(f"/api/coach/reports/{rid}/export").status_code == 404   # 他人 → 404，不洩漏是否存在
    assert admin.get(f"/api/coach/reports/{rid}").status_code == 200
    assert TestClient(client.app).get(f"/api/coach/reports/{rid}").status_code == 401
    assert cb.get("/api/coach/reports/999999").status_code == 404
    assert [r["id"] for r in ca.get("/api/coach/me/reports").json()["reports"]] == [rid]
    assert cb.get("/api/coach/me/reports").json()["reports"] == []
    assert len(admin.get("/api/admin/coach/reports").json()["reports"]) == 1 and cb.get("/api/admin/coach/reports").status_code == 403
    # 一般使用者不能產生他人／團隊／組織報告
    for body in ({"type": "individual", "userId": crew["alice"]}, {"type": "organization"}, {"type": "team", "teamId": 1}):
        assert cb.post("/api/admin/coach/reports", json=body).status_code == 403
    log = admin.get("/api/admin/coach/access-log", params={"limit": 200}).json()
    assert any(e["action"] == "report.view" and not e["allowed"] for e in log) and any(e["action"] == "report.generate" for e in log)


def test_team_and_org_reports_are_not_readable_by_normal_users(client, admin, ready, crew):
    tid = _team(admin, "T1", [crew["alice"], crew["bob"], crew["carol"]])
    tr = admin.post("/api/admin/coach/reports", json={"type": "team", "teamId": tid}).json()["id"]
    orr = admin.post("/api/admin/coach/reports", json={"type": "organization"}).json()["id"]
    ca = new_session(client, "alice", "alice-pw")           # alice 是團隊成員也不行
    for rid in (tr, orr):
        assert ca.get(f"/api/coach/reports/{rid}").status_code == 404 and ca.get(f"/api/coach/reports/{rid}/export?format=md").status_code == 404
    assert ca.get(f"/api/admin/coach/dashboard?scope=team&teamId={tid}").status_code == 403
    assert admin.get(f"/api/coach/reports/{tr}").status_code == 200


def test_admin_can_generate_an_individual_report_for_someone_else_and_it_is_audited(client, admin, ready, crew):
    r = admin.post("/api/admin/coach/reports", json={"type": "individual", "userId": crew["bob"]})
    assert r.status_code == 201 and r.json()["subjectCode"].startswith("U-")
    assert admin.post("/api/admin/coach/reports", json={"type": "individual", "userId": 99999}).status_code == 404
    assert admin.post("/api/admin/coach/reports", json={"type": "individual"}).status_code == 404
    assert admin.post("/api/admin/coach/reports", json={"type": "team"}).status_code == 400
    assert admin.post("/api/admin/coach/reports", json={"type": "team", "teamId": 99999}).status_code == 404
    assert admin.post("/api/admin/coach/reports", json={"type": "bogus"}).status_code == 400
    log = admin.get("/api/admin/coach/access-log", params={"action": "report.generate"}).json()
    assert log and all(e["subjectCode"] for e in log if e["detail"].get("type") == "individual")


# ---------------------------------------------------------------- Dashboard（FR-401）

def test_dashboard_has_eight_blocks_each_with_period_and_insufficient_reasons(client, admin, ready, crew):
    ca = new_session(client, "alice", "alice-pw")
    d = ca.get("/api/coach/me/dashboard").json()
    assert [b["key"] for b in d["blocks"]] == BLOCK_KEYS and d["hasData"] is True
    assert all(b["period"] and b["period"]["from"] for b in d["blocks"])
    assert d["meta"]["simulated"] is False and "不得單獨作為考核" in d["meta"]["disclaimer"] and d["meta"]["calibration"] == "uncalibrated"
    by = {b["key"]: b for b in d["blocks"]}
    assert by["collaboration_score"]["overall"] is not None and by["collaboration_score"]["maturity"]["status"] in ("ok", "insufficient")
    assert by["thinking"]["status"] == "ok" and by["thinking"]["coverage"] >= 0.5 and by["working"]["components"]
    assert by["improvement_coach"]["top"] and by["improvement_coach"]["planProgress"]["total"] >= 1
    ev = by["behavior_evolution"]
    assert ev["available"] is False and "尚無歷史快照" in ev["insufficient"]
    assert by["evidence_explorer"]["total"] > 0 and by["evidence_explorer"]["link"] == "/coach/evidence"
    assert by["observability_coverage"]["sources"] and set(by["observability_coverage"]["dimensionCoverage"]) == {"thinking", "working", "collaboration"}


def test_dashboard_without_llm_shows_insufficient_not_zero(client, admin, crew):
    _run(admin)   # LLM 停用
    d = new_session(client, "alice", "alice-pw").get("/api/coach/me/dashboard").json()
    by = {b["key"]: b for b in d["blocks"]}
    for k in ("thinking", "working"):
        assert by[k]["score"] is None and by[k]["status"] == "insufficient" and "LLM" in by[k]["insufficient"]
    assert by["collaboration_score"]["overall"] is None and by["collaboration_score"]["insufficient"]


def test_dashboard_permissions_and_audit(client, admin, ready, crew):
    ca, cb = new_session(client, "alice", "alice-pw"), new_session(client, "bob", "bob-pw")
    assert cb.get(f"/api/coach/subjects/{crew['alice']}/dashboard").status_code == 403
    assert ca.get(f"/api/coach/subjects/{crew['alice']}/dashboard").status_code == 200
    assert admin.get(f"/api/coach/subjects/{crew['alice']}/dashboard").status_code == 200
    assert admin.get("/api/coach/subjects/99999/dashboard").status_code == 404
    assert TestClient(client.app).get("/api/coach/me/dashboard").status_code == 401
    assert any(e["action"] == "subject.dashboard" and not e["allowed"] for e in admin.get("/api/admin/coach/access-log", params={"limit": 100}).json())
    assert cb.get("/api/coach/me/dashboard").json()["subjectCode"] != ca.get("/api/coach/me/dashboard").json()["subjectCode"]


def test_dashboard_for_a_user_without_data(client, admin, ready, crew):
    d = new_session(client, "dave", "dave-pw").get("/api/coach/me/dashboard").json()
    assert d["hasData"] is False and d["note"] and len(d["blocks"]) == 8


# ---------------------------------------------------------------- Team／Organization（FR-403、404）

def test_team_report_is_aggregate_only_with_no_individuals(client, admin, ready, crew):
    tid = _team(admin, "研發一組", [crew["alice"], crew["bob"], crew["carol"], crew["dave"]])
    c = admin.get(f"/api/admin/coach/dashboard?scope=team&teamId={tid}").json()
    a = c["aggregate"]
    assert c["meta"]["type"] == "team" and c["team"]["name"] == "研發一組" and a["members"] == 4 and a["withData"] == 3 and a["suppressed"] is False
    th = a["dimensions"]["thinking"]
    assert th["scored"] == 3 and th["mean"] is not None and th["insufficient"] == 0 and set(th["distribution"]) == {"0–39", "40–59", "60–74", "75–100"}
    assert "min" not in th and "max" not in th                                               # 不給極值（會指向個人）
    text = json.dumps(c, ensure_ascii=False)
    for who in ("alice", "bob", "carol", "dave", "U-", "SECRET-CONVERSATION", "HOST-A"):
        assert who not in text, who
    assert a["tasksBySource"] and a["recommendationAreas"] and a["maturity"]
    assert "不得單獨作為考核" in c["meta"]["disclaimer"] and c["evolution"]["available"] is False


def test_small_teams_show_only_headcount(client, admin, ready, crew):
    tid = _team(admin, "小組", [crew["alice"], crew["bob"]])
    c = admin.get(f"/api/admin/coach/dashboard?scope=team&teamId={tid}").json()
    assert c["aggregate"] == {"members": 2, "withData": 2, "suppressed": True} and "少於 3" in c["note"] and "不顯示任何彙總值" in c["note"]
    md = admin.get(f"/api/coach/reports/{admin.post('/api/admin/coach/reports', json={'type': 'team', 'teamId': tid}).json()['id']}/export?format=md").text
    assert "人數不足" in md and "維度彙總" not in md


def test_people_without_data_do_not_count_toward_the_threshold(client, admin, ready, crew):
    tid = _team(admin, "三人但一人沒資料", [crew["alice"], crew["bob"], crew["dave"]])
    c = admin.get(f"/api/admin/coach/dashboard?scope=team&teamId={tid}").json()
    assert c["aggregate"]["members"] == 3 and c["aggregate"]["withData"] == 2 and c["aggregate"]["suppressed"] is True


def test_threshold_is_configurable_by_rule_set_param(client, admin, ready, crew):
    tid = _team(admin, "二人組", [crew["alice"], crew["bob"]])
    v = admin.post("/api/admin/coach/rule-sets", json={"params": {"min_team_size": 2}}).json()
    admin.post(f"/api/admin/coach/rule-sets/{v['id']}/activate")
    c = admin.get(f"/api/admin/coach/dashboard?scope=team&teamId={tid}").json()
    assert c["minTeamSize"] == 2 and c["aggregate"]["suppressed"] is False


def test_distribution_cells_below_two_are_suppressed(client, admin, ready, crew):
    tid = _team(admin, "三人", [crew["alice"], crew["bob"], crew["carol"]])
    a = admin.get(f"/api/admin/coach/dashboard?scope=team&teamId={tid}").json()["aggregate"]
    for dist in [a["maturity"], *[d["distribution"] for d in a["dimensions"].values()], *[t for t in a["tendencies"].values()]]:
        for v in (dist.values() if isinstance(dist, dict) else []):
            assert v == "少於 2" or (isinstance(v, int) and v >= 2) or v == 0 or isinstance(v, dict), v


def test_team_membership_history_is_respected(client, admin, ready, crew):
    tid = _team(admin, "歷史", [crew["alice"], crew["bob"], crew["carol"]])
    m = admin.get(f"/api/admin/coach/teams/{tid}/members").json()["members"]
    admin.post(f"/api/admin/coach/teams/{tid}/members/{m[0]['id']}/end", json={"validTo": "2026-06-01"})          # 其中一人 2026-06-01 離開
    assert admin.get(f"/api/admin/coach/dashboard?scope=team&teamId={tid}").json()["aggregate"]["members"] == 2     # 今天
    assert admin.get(f"/api/admin/coach/dashboard?scope=team&teamId={tid}&at=2026-03-01").json()["aggregate"]["members"] == 3   # 離開前


def test_organization_report(client, admin, ready, crew):
    _team(admin, "大組", [crew["alice"], crew["bob"], crew["carol"]])
    _team(admin, "小組", [crew["alice"]])
    c = admin.get("/api/admin/coach/dashboard?scope=organization").json()
    assert c["meta"]["type"] == "organization" and c["aggregate"]["withData"] == 3 and c["aggregate"]["suppressed"] is False
    assert {t["name"]: t["reportable"] for t in c["teams"]} == {"大組": True, "小組": False}
    assert "alice" not in json.dumps(c) and admin.get("/api/admin/coach/dashboard?scope=team").status_code == 400
    assert admin.get("/api/admin/coach/dashboard?scope=team&teamId=99999").status_code == 404
    assert admin.get("/api/admin/coach/dashboard?scope=nope").status_code == 422


def test_group_reports_without_a_run(client, admin, crew):
    tid = _team(admin, "無批次", [crew["alice"], crew["bob"], crew["carol"]])
    c = admin.get(f"/api/admin/coach/dashboard?scope=team&teamId={tid}").json()
    assert "尚未執行過分析批次" in c["note"] and c["aggregate"]["members"] == 3


# ---------------------------------------------------------------- 資料庫

def test_report_shape_constraints(client, admin, ready, crew):
    def insert(t, subject, team):
        with client.app.state.pools.write.connection() as conn:
            conn.execute("INSERT INTO coach_report (type, subject_user_id, team_id, formula_versions, generated_by, content, content_hash) VALUES (%s,%s,%s,'{}'::jsonb,'x','{}'::jsonb,'h')", (t, subject, team))
    for bad in (("individual", None, None), ("team", 1, None), ("organization", 1, None), ("individual", 1, 1), ("bogus", None, None)):
        with pytest.raises(psycopg.errors.CheckViolation):
            insert(*bad)


def test_reports_survive_user_deletion_but_only_admin_can_read_them(client, admin, ready, crew):
    ca = new_session(client, "alice", "alice-pw")
    rid = ca.post("/api/coach/me/reports").json()["id"]
    assert admin.delete(f"/api/admin/users/{crew['alice']}").status_code == 204
    assert admin.get(f"/api/coach/reports/{rid}").status_code == 200


def test_env_endpoint_reports_the_simulated_flag(client, admin, crew):
    ca = new_session(client, "alice", "alice-pw")
    assert ca.get("/api/coach/env").json() == {"simulated": False}
    client.app.state.settings = dataclasses.replace(client.app.state.settings, coach_simulated=True)
    assert ca.get("/api/coach/env").json() == {"simulated": True}
    assert TestClient(client.app).get("/api/coach/env").status_code == 401
