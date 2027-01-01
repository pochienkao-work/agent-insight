"""測試用的 AgentMonitor 假資料（去識別化）。固定數值，方便精確斷言。

身分（電腦, 帳號, 來源）與預期用量（單價：輸入 3、輸出 15、快取寫入 3.75、快取讀取 0.3，單位 USD／百萬 token）：

| 身分                         | 說明                                   | token 合計 | 費用 USD |
|------------------------------|----------------------------------------|-----------|----------|
| HOST-A / alice / claude-code | 2 則回應：(1000+500)、(2000+1000)       | 4500      | 0.0315   |
| HOST-A / bob   / codex       | 1 則回應：(500+100)                     | 600       | 0.0030   |
| HOST-B / carol / claude-code | 1 則回應：(4000+2000)                   | 6000      | 0.0420   |
| HOST-B / carol / gemini      | 1 則回應，無 token 用量                  | 0         | 0        |
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

NOW = datetime.now(timezone.utc)

PRICE = {"model": "test-model", "in": 3, "out": 15, "cw": 3.75, "cr": 0.3}

EXPECTED = {
    "alice": {"total": 4500, "cost": 0.0315, "responses": 2},
    "bob": {"total": 600, "cost": 0.0030, "responses": 1},
    "carol_claude": {"total": 6000, "cost": 0.0420, "responses": 1},
    "carol_gemini": {"total": 0, "responses": 1},
    "all_total": 11100,
    "all_cost": 0.0765,
}

SESSION_IDS = {"alice": "S-ALICE-1", "bob": "S-BOB-1", "carol": "S-CAROL-1", "carol_gemini": "S-CAROL-G1"}


def _project(conn, host, osu, source, folder, display) -> int:
    return conn.execute(
        "INSERT INTO project (folder_key, display_path, source, os_user, hostname) VALUES (%s,%s,%s,%s,%s) RETURNING id",
        (folder, display, source, osu, host),
    ).fetchone()[0]


def _session(conn, sid, pid, host, osu, source, title, first, last) -> None:
    conn.execute(
        "INSERT INTO session (session_id, project_id, title, first_ts, last_ts, source, os_user, hostname) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
        (sid, pid, title, first, last, source, osu, host),
    )


def _message(conn, sid, role, ts, model=None, skill=None, command=None, text="", usage=None, source="claude-code") -> int:
    mid = conn.execute(
        "INSERT INTO message (session_id, external_id, role, ts, model, skill, command, source) "
        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id",
        (sid, uuid.uuid4().hex, role, ts, model, skill, command, source),
    ).fetchone()[0]
    if text:
        conn.execute("INSERT INTO message_part (message_id, line_uuid, content) VALUES (%s,%s,%s)", (mid, uuid.uuid4().hex, text))
    if usage:
        i, o, cc, cr = usage
        conn.execute(
            "INSERT INTO usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens) VALUES (%s,%s,%s,%s,%s)",
            (mid, i, o, cc, cr),
        )
    return mid


def _tool(conn, mid, name, file_path=None, skill_name=None) -> None:
    conn.execute(
        "INSERT INTO tool_call (tool_use_id, message_id, name, file_path, skill_name) VALUES (%s,%s,%s,%s,%s)",
        (uuid.uuid4().hex, mid, name, file_path, skill_name),
    )


def seed(conn, now: datetime = NOW) -> None:
    m = PRICE["model"]
    conn.execute(
        "INSERT INTO model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from) "
        "VALUES (%s,%s,%s,%s,%s,%s)",
        (m, PRICE["in"], PRICE["out"], PRICE["cw"], PRICE["cr"], datetime(2020, 1, 1, tzinfo=timezone.utc)),
    )
    t = lambda minutes: now - timedelta(minutes=minutes)  # noqa: E731

    # alice：Claude，2 個提問／回應，含 SKILL 歸屬與檔案變更
    p = _project(conn, "HOST-A", "alice", "claude-code", "alice-proj", "/work/alice")
    _session(conn, SESSION_IDS["alice"], p, "HOST-A", "alice", "claude-code", "Alice 的工作階段", t(60), t(20))
    _message(conn, SESSION_IDS["alice"], "user", t(60), text="alice 想問 alpha 專案的進度")
    a1 = _message(conn, SESSION_IDS["alice"], "assistant", t(50), model=m, skill="brainstorm", text="好的 這是 alpha 的回覆", usage=(1000, 500, 0, 0))
    _tool(conn, a1, "Edit", file_path="/work/alice/a.py")
    _tool(conn, a1, "Skill", skill_name="brainstorm")
    _message(conn, SESSION_IDS["alice"], "user", t(30), command="brainstorm", text="/brainstorm 新點子")
    _message(conn, SESSION_IDS["alice"], "assistant", t(20), model=m, text="第二則回覆", usage=(2000, 1000, 0, 0))

    # bob：Codex
    p = _project(conn, "HOST-A", "bob", "codex", "bob-proj", "/work/bob")
    _session(conn, SESSION_IDS["bob"], p, "HOST-A", "bob", "codex", "Bob 的祕密提問", t(45), t(40))
    _message(conn, SESSION_IDS["bob"], "user", t(45), text="bob 的祕密提問內容", source="codex")
    _message(conn, SESSION_IDS["bob"], "assistant", t(40), model=m, text="bob 的回覆", usage=(500, 100, 0, 0), source="codex")

    # carol：Claude 與 Gemini（Gemini 沒有 token 用量）
    p = _project(conn, "HOST-B", "carol", "claude-code", "carol-proj", "/work/carol")
    _session(conn, SESSION_IDS["carol"], p, "HOST-B", "carol", "claude-code", "Carol 的提問", t(35), t(30))
    _message(conn, SESSION_IDS["carol"], "user", t(35), text="carol question alpha")
    _message(conn, SESSION_IDS["carol"], "assistant", t(30), model=m, text="carol answer", usage=(4000, 2000, 0, 0))
    p = _project(conn, "HOST-B", "carol", "gemini", "carol-gem", "/work/carol-gem")
    _session(conn, SESSION_IDS["carol_gemini"], p, "HOST-B", "carol", "gemini", "Carol Gemini", t(25), t(24))
    _message(conn, SESSION_IDS["carol_gemini"], "user", t(25), text="gemini 提問", source="gemini")
    _message(conn, SESSION_IDS["carol_gemini"], "assistant", t(24), model="gemini-x", text="gemini 回覆", source="gemini")
