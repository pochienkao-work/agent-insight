"""Session 清單、全文搜尋、詳情與產出。由 apps/agent-monitor/src/main/queries/sessions.ts 移植，口徑一致。
不在範圍內的 session 一律回傳 None（呼叫端轉為 404，不洩漏是否存在）。"""
from __future__ import annotations

import re
from datetime import datetime

from ..db import dict_exec
from .schema import Features, features
from .scope import Scope
from .stats import n
from .timerange import resolve_range


def _iso(v) -> str | None:
    return v.isoformat() if v else None


def clamp(v: int | None, default: int, maximum: int) -> int:
    value = default if v is None else v
    return min(maximum, max(1, int(value)))


def like_pattern(q: str) -> str:
    """將使用者輸入轉為 ILIKE 的字面比對（跳脫 % _ \\）。"""
    return "%" + re.sub(r"([\\%_])", r"\\\1", q) + "%"


def session_select(f: Features, extra: str = "") -> str:
    """extra：附加在欄位清單尾端的欄位（須以逗號開頭）。"""
    sub = "s.is_subagent, s.agent_name, s.parent_session_id" if f.subagent else "false AS is_subagent, NULL::text AS agent_name, NULL::text AS parent_session_id"
    return _SESSION_SELECT.replace("{subagent}", sub).replace("{extra}", extra)


_SESSION_SELECT = """
  SELECT {subagent}, s.session_id, s.source, s.hostname, s.os_user, s.title, s.first_ts, s.last_ts,
         p.id AS project_id, p.folder_key, p.display_path,
         (SELECT count(*) FROM message m WHERE m.session_id = s.session_id) AS messages,
         (SELECT coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0)
            FROM usage u JOIN message m ON m.id = u.message_id WHERE m.session_id = s.session_id) AS tokens,
         EXISTS (SELECT 1 FROM usage u JOIN message m ON m.id = u.message_id WHERE m.session_id = s.session_id) AS has_tokens,
         (SELECT count(DISTINCT t.file_path) FROM tool_call t JOIN message m ON m.id = t.message_id
            WHERE m.session_id = s.session_id AND t.file_path IS NOT NULL) AS changed_files{extra}
  FROM session s JOIN project p ON p.id = s.project_id"""


def to_summary(r: dict) -> dict:
    return {
        "sessionId": r["session_id"],
        "source": r["source"],
        "hostname": r["hostname"],
        "osUser": r["os_user"],
        "title": r["title"],
        "projectId": n(r["project_id"]),
        "folderKey": r["folder_key"],
        "displayPath": r["display_path"],
        "firstTs": _iso(r["first_ts"]),
        "lastTs": _iso(r["last_ts"]),
        "messages": n(r["messages"]),
        "tokens": n(r["tokens"]),
        "hasTokens": bool(r["has_tokens"]),
        "changedFiles": n(r["changed_files"]),
        "isSubagent": bool(r["is_subagent"]),
        "agentName": r["agent_name"],
        "parentSessionId": r["parent_session_id"],
    }


def list_sessions(
    conn, scope: Scope, tz: str, range_key: str = "all", limit: int | None = None, offset: int | None = None,
    project_id: int | None = None, now: datetime | None = None, q: str = "",
) -> list[dict]:
    """依最後活動時間由新到舊。

    有關鍵字時只列出內容或標題符合者，並附 matchCount（命中訊息數）與 snippet（最早一則命中的片段）；
    此時時間範圍依命中訊息的時間（只有標題符合者依最後活動時間）。"""
    q = (q or "").strip()
    rng = resolve_range(range_key, tz, now)
    params = {
        "t_from": rng.start, "t_to": rng.end, "lim": clamp(limit, 50, 200), "off": max(0, int(offset or 0)),
        "pid": project_id, **scope.params(),
    }
    in_range = "s.last_ts >= %(t_from)s AND s.last_ts < %(t_to)s"
    cte = join = extra = ""
    if q:
        params["q"] = like_pattern(q)
        cte = """WITH hit AS (
          SELECT m.session_id, count(DISTINCT m.id) AS match_count,
                 (array_agg(p.content ORDER BY m.ts, m.id, p.seq))[1] AS match_content
            FROM message_part p JOIN message m ON m.id = p.message_id
           WHERE m.ts >= %(t_from)s AND m.ts < %(t_to)s AND p.content ILIKE %(q)s ESCAPE '\\'
           GROUP BY m.session_id)"""
        join = "LEFT JOIN hit ON hit.session_id = s.session_id"
        extra = ", hit.match_count, hit.match_content"
        in_range = f"(hit.session_id IS NOT NULL OR (s.title ILIKE %(q)s ESCAPE '\\' AND {in_range}))"
    where = f"WHERE {in_range} AND {scope.sql('s')}"
    if project_id is not None:
        where += " AND p.id = %(pid)s"
    rows = dict_exec(
        conn,
        f"{cte} {session_select(features(conn), extra)} {join} {where} "
        "ORDER BY s.last_ts DESC NULLS LAST, s.session_id LIMIT %(lim)s OFFSET %(off)s",
        params,
    ).fetchall()
    if not q:
        return [to_summary(r) for r in rows]
    needle = q.lower()
    return [
        {**to_summary(r), "matchCount": n(r["match_count"]),
         "snippet": make_snippet(r["match_content"], needle) if r["match_content"] is not None else None}
        for r in rows
    ]


def get_session_summary(conn, session_id: str, scope: Scope) -> dict | None:
    """取單一 session 摘要；不在範圍內回傳 None（來源篩選不影響）。"""
    sc = scope.without_source()
    row = dict_exec(
        conn, f"{session_select(features(conn))} WHERE s.session_id = %(sid)s AND {sc.sql('s')}", {"sid": session_id, **sc.params()}
    ).fetchone()
    return to_summary(row) if row else None


def make_snippet(content: str, needle_lower: str, radius: int = 60) -> str:
    """取命中位置前後的片段；沒有關鍵字時取開頭。"""
    flat = re.sub(r"\s+", " ", content).strip()
    idx = flat.lower().find(needle_lower) if needle_lower else -1
    if idx < 0:
        return flat[: radius * 2] + "…" if len(flat) > radius * 2 else flat
    start = max(0, idx - radius)
    end = min(len(flat), idx + len(needle_lower) + radius)
    return ("…" if start > 0 else "") + flat[start:end] + ("…" if end < len(flat) else "")


def search_messages(
    conn, scope: Scope, tz: str, q: str = "", range_key: str = "all", limit: int | None = None, offset: int | None = None,
    now: datetime | None = None,
) -> dict:
    """關鍵字搜尋提問與 AI 回應全文；關鍵字空白時回傳最近的訊息。"""
    q = (q or "").strip()
    rng = resolve_range(range_key, tz, now)
    lim = clamp(limit, 20, 100)
    off = max(0, int(offset or 0))
    params = {"t_from": rng.start, "t_to": rng.end, "q": like_pattern(q) if q else None, "lim": lim, "off": off, **scope.params()}
    cond = "AND p.content ILIKE %(q)s ESCAPE '\\'" if q else ""
    base = f"""
    FROM message_part p
    JOIN message m ON m.id = p.message_id
    JOIN session s ON s.session_id = m.session_id
    JOIN project pr ON pr.id = s.project_id
    WHERE m.ts >= %(t_from)s AND m.ts < %(t_to)s {cond} AND {scope.sql('s')}"""
    total = dict_exec(conn, f"SELECT count(DISTINCT m.id) AS c {base}", params).fetchone()
    rows = dict_exec(
        conn,
        f"""SELECT * FROM (
       SELECT DISTINCT ON (m.id) m.id AS message_id, m.role, m.ts, s.session_id, s.source, s.hostname, s.os_user, s.title,
              pr.id AS project_id, pr.folder_key, pr.display_path, p.content
       {base}
       ORDER BY m.id, p.seq
     ) x ORDER BY ts DESC, message_id DESC LIMIT %(lim)s OFFSET %(off)s""",
        params,
    ).fetchall()
    needle = q.lower()
    hits = [
        {
            "messageId": n(r["message_id"]),
            "source": r["source"],
            "hostname": r["hostname"],
            "osUser": r["os_user"],
            "role": r["role"],
            "ts": r["ts"].isoformat(),
            "sessionId": r["session_id"],
            "sessionTitle": r["title"],
            "projectId": n(r["project_id"]),
            "folderKey": r["folder_key"],
            "displayPath": r["display_path"],
            "snippet": make_snippet(r["content"], needle),
        }
        for r in rows
    ]
    return {"total": n(total["c"]), "hits": hits}


def get_session_detail(conn, session_id: str, scope: Scope) -> dict | None:
    """單一 session 的完整對話；不在範圍內回傳 None。"""
    session = get_session_summary(conn, session_id, scope)
    if session is None:
        return None
    rows = dict_exec(
        conn,
        """SELECT m.id, m.role, m.ts, m.model, m.skill, m.command, m.sidechain,
            coalesce((SELECT string_agg(p.content, E'\\n' ORDER BY p.seq) FROM message_part p WHERE p.message_id = m.id), '') AS text
     FROM message m WHERE m.session_id = %(sid)s ORDER BY m.ts, m.id""",
        {"sid": session_id},
    ).fetchall()
    messages = [
        {
            "messageId": n(x["id"]), "role": x["role"], "ts": x["ts"].isoformat(), "model": x["model"], "skill": x["skill"],
            "command": x["command"], "sidechain": x["sidechain"], "text": x["text"], "toolCalls": [],
        }
        for x in rows
    ]
    f = features(conn)
    _attach_tool_calls(conn, f, session_id, messages)
    parent, children = _links(conn, f, session, scope.without_source())
    return {"session": session, "messages": messages, "parent": parent, "children": children}


def _attach_tool_calls(conn, f: Features, session_id: str, messages: list[dict]) -> None:
    """依時間軸附上工具呼叫。超過保存期限但尚未清除的指令不顯示。"""
    kind = "t.action_kind" if f.detail or f.subagent else "NULL::text"
    detail = (
        "CASE WHEN m.ts >= now() - make_interval(days => (SELECT detail_days FROM retention_setting WHERE id = 1)) THEN t.input_text END"
        if f.detail else "NULL::text"
    )
    by_id = {x["messageId"]: x for x in messages}
    for t in dict_exec(
        conn,
        f"""SELECT t.message_id, t.name, t.file_path, t.skill_name, {kind} AS action_kind, {detail} AS input
            FROM tool_call t JOIN message m ON m.id = t.message_id
            WHERE m.session_id = %(sid)s ORDER BY m.ts, m.id, length(t.tool_use_id), t.tool_use_id""",
        {"sid": session_id},
    ):
        message = by_id.get(n(t["message_id"]))
        if message is not None:
            message["toolCalls"].append({"name": t["name"], "filePath": t["file_path"], "skillName": t["skill_name"],
                                         "actionKind": t["action_kind"], "input": t["input"]})


def _links(conn, f: Features, session: dict, scope: Scope) -> tuple[dict | None, list[dict]]:
    """主／子對話連結：只列出同一（電腦, 帳號）且在查詢範圍內的對話。"""
    if not f.subagent:
        return None, []
    params = {"sid": session["sessionId"], "pid": session["parentSessionId"], "h": session["hostname"], "u": session["osUser"], **scope.params()}

    def query(where: str) -> list[dict]:
        rows = dict_exec(
            conn,
            f"""SELECT s.session_id, s.title, s.agent_name FROM session s
                WHERE {where} AND s.hostname = %(h)s AND s.os_user = %(u)s AND {scope.sql('s')} ORDER BY s.first_ts, s.session_id""",
            params,
        ).fetchall()
        return [{"sessionId": r["session_id"], "title": r["title"], "agentName": r["agent_name"]} for r in rows]

    parent = query("s.session_id = %(pid)s") if session["parentSessionId"] else []
    return (parent[0] if parent else None), query("s.parent_session_id = %(sid)s")


def get_session_outputs(conn, session_id: str, scope: Scope) -> dict | None:
    """由 Edit／Write 等工具呼叫推算的檔案變更清單；不在範圍內回傳 None。"""
    session = get_session_summary(conn, session_id, scope)
    if session is None:
        return None
    rows = dict_exec(
        conn,
        """SELECT t.file_path, array_agg(DISTINCT t.name ORDER BY t.name) AS tools, count(*) AS changes,
            min(m.ts) AS first_ts, max(m.ts) AS last_ts
     FROM tool_call t JOIN message m ON m.id = t.message_id
     WHERE m.session_id = %(sid)s AND t.file_path IS NOT NULL
     GROUP BY t.file_path ORDER BY max(m.ts) DESC, t.file_path""",
        {"sid": session_id},
    ).fetchall()
    files = [
        {"filePath": x["file_path"], "tools": x["tools"], "changes": n(x["changes"]),
         "firstTs": x["first_ts"].isoformat(), "lastTs": x["last_ts"].isoformat()}
        for x in rows
    ]
    return {"session": session, "files": files}
