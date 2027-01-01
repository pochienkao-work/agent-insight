"""統計查詢（token 與費用、來源、專案、SKILL、每小時）。

由 apps/agent-monitor/src/main/queries/stats.ts 以 SQL 為準移植，口徑一致；
差別只在範圍條件（見 scope.py）與時區（由呼叫端傳入）。所有查詢只用唯讀池與具名參數。
回傳欄位名稱為 camelCase，與 AgentMonitor 的 shared/stats.ts 型別一致。
"""
from __future__ import annotations

from typing import Any

from ..db import dict_exec
from .schema import features
from .scope import Scope, source_rank
from .timerange import TimeRange

SYNTHETIC = "<synthetic>"
CLAUDE = "claude-code"


def n(v: Any) -> float | int:
    """None→0；Decimal／int／float 一律轉成 JSON 可傳遞的數字。"""
    if v is None:
        return 0
    f = float(v)
    return int(f) if f.is_integer() and not isinstance(v, float) else f


def _time_params(rng: TimeRange) -> dict:
    return {"t_from": rng.start, "t_to": rng.end}


_ALIAS_JOIN = """
  LEFT JOIN LATERAL (
    SELECT ma.priced_as FROM model_alias ma
    WHERE u.message_id IS NOT NULL AND p.id IS NULL AND ma.model = m.model AND ma.effective_from <= m.ts
    ORDER BY ma.effective_from DESC LIMIT 1
  ) al ON true
  LEFT JOIN LATERAL (
    SELECT mp.* FROM model_price mp
    WHERE al.priced_as IS NOT NULL AND mp.model = al.priced_as AND mp.effective_from <= m.ts
    ORDER BY mp.effective_from DESC LIMIT 1
  ) ep ON true"""

_ALIAS_COLUMNS = """ep.id AS est_price_id,
         CASE WHEN ep.id IS NULL THEN NULL ELSE
           (u.input_tokens * ep.input_per_mtok + u.output_tokens * ep.output_per_mtok
            + u.cache_creation_tokens * ep.cache_write_per_mtok + u.cache_read_tokens * ep.cache_read_per_mtok) / 1000000.0
         END AS est_cost"""

_NO_ALIAS_COLUMNS = "NULL::bigint AS est_price_id, NULL::numeric AS est_cost"


def priced_usage(scope: Scope, alias: bool) -> str:
    """範圍內的 AI 回應，搭配「訊息發生當下生效的單價」。
    沒有 token 用量的回應（Gemini、Copilot）列入（has_usage = false），計入次數但不計 token 與費用；
    沒有單價的模型 price_id 為 NULL，費用不計入並另外計數。
    沒有本身單價但有管理者設定的單價對應者另算 est_cost，一律視為估算，不併入 cost。
    alias：資料庫是否有單價對應表（見 schema.features）。"""
    columns, join = (_ALIAS_COLUMNS, _ALIAS_JOIN) if alias else (_NO_ALIAS_COLUMNS, "")
    return f"""
  SELECT m.id, m.model, m.ts, m.session_id, sc.source, sc.project_id, sc.hostname, sc.os_user,
         (u.message_id IS NOT NULL) AS has_usage,
         coalesce(u.input_tokens, 0) AS i, coalesce(u.output_tokens, 0) AS o,
         coalesce(u.cache_creation_tokens, 0) AS cc, coalesce(u.cache_read_tokens, 0) AS cr,
         p.id AS price_id,
         CASE WHEN p.id IS NULL THEN NULL ELSE
           (u.input_tokens * p.input_per_mtok + u.output_tokens * p.output_per_mtok
            + u.cache_creation_tokens * p.cache_write_per_mtok + u.cache_read_tokens * p.cache_read_per_mtok) / 1000000.0
         END AS cost,
         {columns}
  FROM message m
  JOIN session sc ON sc.session_id = m.session_id AND {scope.sql('sc')}
  LEFT JOIN usage u ON u.message_id = m.id
  LEFT JOIN LATERAL (
    SELECT mp.* FROM model_price mp
    WHERE u.message_id IS NOT NULL AND mp.model = m.model AND mp.effective_from <= m.ts
    ORDER BY mp.effective_from DESC LIMIT 1
  ) p ON true{join}
  WHERE m.ts >= %(t_from)s AND m.ts < %(t_to)s AND m.role = 'assistant' AND coalesce(m.model, '') <> '{SYNTHETIC}'"""


TOKEN_SUMS = """
  coalesce(sum(i), 0) AS input, coalesce(sum(o), 0) AS output,
  coalesce(sum(cc), 0) AS cache_creation, coalesce(sum(cr), 0) AS cache_read,
  coalesce(sum(i + o + cc + cr), 0) AS total,
  count(*) AS messages,
  coalesce(sum(cost), 0) AS cost_usd,
  count(*) FILTER (WHERE has_usage AND price_id IS NULL AND est_price_id IS NULL) AS unpriced,
  count(*) FILTER (WHERE has_usage AND est_price_id IS NOT NULL) AS estimated,
  coalesce(sum(est_cost), 0) AS estimated_cost_usd,
  count(*) FILTER (WHERE has_usage AND price_id IS NOT NULL) AS priced,
  count(*) FILTER (WHERE has_usage) AS with_usage,
  count(*) FILTER (WHERE NOT has_usage) AS no_usage"""


def counts(r: dict) -> dict:
    return {
        "input": n(r["input"]),
        "output": n(r["output"]),
        "cacheCreation": n(r["cache_creation"]),
        "cacheRead": n(r["cache_read"]),
        "total": n(r["total"]),
        "costUsd": n(r["cost_usd"]),
        "unpricedMessages": n(r["unpriced"]),
        "costAvailable": n(r["priced"]) > 0,
        "costIncomplete": n(r["unpriced"]) > 0 or n(r["no_usage"]) > 0 or n(r["estimated"]) > 0,
        "estimatedCostUsd": n(r["estimated_cost_usd"]),
        "estimatedMessages": n(r["estimated"]),
    }


def get_token_stats(conn, rng: TimeRange, scope: Scope) -> dict:
    pu = priced_usage(scope, features(conn).alias)
    params = {**_time_params(rng), **scope.params()}
    t = dict_exec(conn, f"WITH b AS ({pu}) SELECT {TOKEN_SUMS} FROM b", params).fetchone()
    by_model = dict_exec(
        conn,
        f"WITH b AS ({pu}) SELECT coalesce(model, '(未知)') AS model, {TOKEN_SUMS} FROM b GROUP BY model ORDER BY total DESC",
        params,
    ).fetchall()
    by_source = get_source_stats(conn, rng, scope)
    no_token_sources = [s["source"] for s in by_source if not s["hasTokens"]]
    totals = {**counts(t), "messages": n(t["messages"])}
    if no_token_sources:  # 有來源完全沒有 token 紀錄時，合併費用不完整
        totals["costIncomplete"] = True
    return {
        "range": {"from": rng.start.isoformat(), "to": rng.end.isoformat()},
        "totals": totals,
        "byModel": [{"model": r["model"], "messages": n(r["messages"]), **counts(r)} for r in by_model],
        "bySource": by_source,
        "noTokenSources": no_token_sources,
    }


def _blank_source(source: str) -> dict:
    return {
        "source": source, "messages": 0, "prompts": 0, "sessions": 0, "input": 0, "output": 0, "cacheCreation": 0,
        "cacheRead": 0, "total": 0, "costUsd": 0, "unpricedMessages": 0, "costAvailable": False,
        "costIncomplete": False, "hasTokens": False, "estimatedCostUsd": 0, "estimatedMessages": 0,
    }


def get_source_stats(conn, rng: TimeRange, scope: Scope) -> list[dict]:
    """依來源 Agent 拆分：只含範圍內有訊息的來源，依固定順序排列。"""
    pu = priced_usage(scope, features(conn).alias)
    params = {**_time_params(rng), **scope.params()}
    usage = dict_exec(conn, f"WITH b AS ({pu}) SELECT source, {TOKEN_SUMS} FROM b GROUP BY source", params).fetchall()
    activity = dict_exec(
        conn,
        f"""SELECT sc.source, count(*) FILTER (WHERE m.role = 'user' AND NOT m.sidechain) AS prompts, count(DISTINCT m.session_id) AS sessions
            FROM message m JOIN session sc ON sc.session_id = m.session_id AND {scope.sql('sc')}
            WHERE m.ts >= %(t_from)s AND m.ts < %(t_to)s GROUP BY sc.source""",
        params,
    ).fetchall()
    by_source: dict[str, dict] = {}
    for r in usage:
        by_source[r["source"]] = {
            **_blank_source(r["source"]), **counts(r), "messages": n(r["messages"]), "hasTokens": n(r["with_usage"]) > 0,
        }
    for r in activity:
        s = by_source.setdefault(r["source"], _blank_source(r["source"]))
        s["prompts"] = n(r["prompts"])
        s["sessions"] = n(r["sessions"])
    return sorted(by_source.values(), key=lambda s: (source_rank(s["source"]), s["source"]))


def get_project_stats(conn, rng: TimeRange, scope: Scope, limit: int | None = None) -> list[dict]:
    """各專案的 token 與費用占比（依總 token 由高到低；沒有 token 的來源也會列出）。"""
    pu = priced_usage(scope, features(conn).alias)
    params = {**_time_params(rng), **scope.params()}
    lim = f"LIMIT {max(1, int(limit))}" if limit else ""
    rows = dict_exec(
        conn,
        f"""WITH b AS ({pu}),
     agg AS (SELECT project_id, {TOKEN_SUMS} FROM b GROUP BY project_id),
     proj AS (
       SELECT p.id AS project_id, p.folder_key, p.display_path, p.source, p.hostname AS p_hostname, p.os_user AS p_os_user, a.*,
              (SELECT count(DISTINCT s.session_id) FROM session s JOIN message m ON m.session_id = s.session_id
                WHERE s.project_id = p.id AND m.ts >= %(t_from)s AND m.ts < %(t_to)s) AS sessions,
              (SELECT max(m.ts) FROM message m JOIN session s ON s.session_id = m.session_id
                WHERE s.project_id = p.id AND m.ts >= %(t_from)s AND m.ts < %(t_to)s) AS last_ts
       FROM project p LEFT JOIN agg a ON a.project_id = p.id
       WHERE {scope.sql('p')}
     )
     SELECT * FROM proj WHERE sessions > 0
     ORDER BY coalesce(total, 0) DESC, sessions DESC, folder_key
     {lim}""",
        params,
    ).fetchall()
    out = []
    for x in rows:
        base = {k: x.get(k) for k in ("input", "output", "cache_creation", "cache_read", "total", "cost_usd", "unpriced", "priced", "no_usage", "estimated", "estimated_cost_usd")}
        out.append(
            {
                "projectId": n(x["project_id"]),
                "source": x["source"],
                "hostname": x["p_hostname"],
                "osUser": x["p_os_user"],
                "folderKey": x["folder_key"],
                "displayPath": x["display_path"],
                "messages": n(x["messages"]),
                "sessions": n(x["sessions"]),
                "lastTs": x["last_ts"].isoformat() if x["last_ts"] else None,
                **counts(base),
            }
        )
    return out


def get_skill_stats(conn, rng: TimeRange, scope: Scope) -> dict:
    """SKILL 使用比重（僅 Claude 的回應）＋工具呼叫統計（各來源）。口徑同 AgentMonitor。
    Codex、Gemini 單獨篩選時以 SKILL 被讀取／啟用「次數」呈現（basis = reads，為推估）。"""
    sc = scope.sql("sc")
    params = {**_time_params(rng), **scope.params()}
    rows = dict_exec(
        conn,
        f"""SELECT m.skill AS skill, count(*) AS messages,
            coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0) AS tokens
     FROM message m JOIN session sc ON sc.session_id = m.session_id AND {sc} AND sc.source = '{CLAUDE}'
          LEFT JOIN usage u ON u.message_id = m.id
     WHERE m.role = 'assistant' AND m.ts >= %(t_from)s AND m.ts < %(t_to)s
     GROUP BY m.skill ORDER BY messages DESC, m.skill NULLS LAST""",
        params,
    ).fetchall()
    total_messages = sum(n(r["messages"]) for r in rows)
    skill_rows = [
        {
            "skill": r["skill"],
            "messages": n(r["messages"]),
            "tokens": n(r["tokens"]),
            "share": 0 if total_messages == 0 else n(r["messages"]) / total_messages,
        }
        for r in rows
    ]
    inv = dict_exec(
        conn,
        f"""SELECT skill, sum(slash) AS slash, sum(tool) AS tool FROM (
       SELECT m.command AS skill, 1 AS slash, 0 AS tool FROM message m
         JOIN session sc ON sc.session_id = m.session_id AND {sc} AND sc.source = '{CLAUDE}'
        WHERE m.role = 'user' AND NOT m.sidechain AND m.command IS NOT NULL AND m.ts >= %(t_from)s AND m.ts < %(t_to)s
       UNION ALL
       SELECT t.skill_name, 0, 1 FROM tool_call t JOIN message m ON m.id = t.message_id
         JOIN session sc ON sc.session_id = m.session_id AND {sc}
        WHERE t.skill_name IS NOT NULL AND m.ts >= %(t_from)s AND m.ts < %(t_to)s
     ) x GROUP BY skill ORDER BY sum(slash) + sum(tool) DESC, skill""",
        params,
    ).fetchall()
    invocations = [{"skill": r["skill"], "slashCommands": n(r["slash"]), "toolCalls": n(r["tool"])} for r in inv]
    tc = dict_exec(
        conn,
        f"""SELECT sc.source, t.name, count(*) AS calls, count(DISTINCT m.id) AS messages
     FROM tool_call t JOIN message m ON m.id = t.message_id
          JOIN session sc ON sc.session_id = m.session_id AND {sc}
     WHERE m.ts >= %(t_from)s AND m.ts < %(t_to)s
     GROUP BY sc.source, t.name ORDER BY count(*) DESC, sc.source, t.name LIMIT 100""",
        params,
    ).fetchall()
    tools = [{"source": r["source"], "name": r["name"], "calls": n(r["calls"]), "messages": n(r["messages"])} for r in tc]

    src = scope.source
    if src in ("codex", "gemini", "antigravity") and invocations:
        total = sum(x["toolCalls"] for x in invocations)
        read_rows = [
            {"skill": x["skill"], "messages": x["toolCalls"], "tokens": 0, "share": 0 if total == 0 else x["toolCalls"] / total}
            for x in invocations
        ]
        return {"totalMessages": total, "rows": read_rows, "invocations": invocations, "concept": "skill", "basis": "reads", "tools": tools}
    concept = "tool" if src in ("codex", "antigravity") else "activity" if src in ("gemini", "copilot") else "skill"
    return {"totalMessages": total_messages, "rows": skill_rows, "invocations": invocations, "concept": concept, "basis": "attribution", "tools": tools}


def get_hourly_stats(conn, rng: TimeRange, tz: str, scope: Scope) -> dict:
    """每小時使用狀況（依傳入時區的整點）；series 只含有資料的整點，heatmap 為「星期 × 小時」。"""
    params = {**_time_params(rng), "tz": tz, **scope.params()}
    frm = f"""FROM message m JOIN session sc ON sc.session_id = m.session_id AND {scope.sql('sc')}
     LEFT JOIN usage u ON u.message_id = m.id"""
    series = dict_exec(
        conn,
        f"""SELECT to_char(date_trunc('hour', m.ts AT TIME ZONE %(tz)s), 'YYYY-MM-DD"T"HH24":00"') AS hour,
            count(*) FILTER (WHERE m.role = 'assistant') AS messages,
            count(*) FILTER (WHERE m.role = 'user' AND NOT m.sidechain) AS prompts,
            coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0) AS tokens
     {frm}
     WHERE m.ts >= %(t_from)s AND m.ts < %(t_to)s
     GROUP BY 1 ORDER BY 1""",
        params,
    ).fetchall()
    heat = dict_exec(
        conn,
        f"""SELECT extract(dow FROM (m.ts AT TIME ZONE %(tz)s))::int AS dow,
            extract(hour FROM (m.ts AT TIME ZONE %(tz)s))::int AS hour,
            count(*) FILTER (WHERE m.role = 'assistant') AS messages,
            coalesce(sum(u.input_tokens + u.output_tokens + u.cache_creation_tokens + u.cache_read_tokens), 0) AS tokens
     {frm}
     WHERE m.ts >= %(t_from)s AND m.ts < %(t_to)s
     GROUP BY 1, 2 ORDER BY 1, 2""",
        params,
    ).fetchall()
    return {
        "timezone": tz,
        "series": [
            {"hour": r["hour"], "messages": n(r["messages"]), "prompts": n(r["prompts"]), "tokens": n(r["tokens"])} for r in series
        ],
        "heatmap": [{"dow": n(r["dow"]), "hour": n(r["hour"]), "messages": n(r["messages"]), "tokens": n(r["tokens"])} for r in heat],
    }


def get_identity_stats(conn, rng: TimeRange, scope: Scope) -> list[dict]:
    """依（電腦, 帳號）拆分的用量（全體統計用）：回應數、提問數、session 數、token、費用。"""
    pu = priced_usage(scope, features(conn).alias)
    params = {**_time_params(rng), **scope.params()}
    usage = dict_exec(
        conn, f"WITH b AS ({pu}) SELECT hostname, os_user, {TOKEN_SUMS} FROM b GROUP BY hostname, os_user", params
    ).fetchall()
    activity = dict_exec(
        conn,
        f"""SELECT sc.hostname, sc.os_user, count(*) FILTER (WHERE m.role = 'user' AND NOT m.sidechain) AS prompts,
                   count(DISTINCT m.session_id) AS sessions, max(m.ts) AS last_ts
            FROM message m JOIN session sc ON sc.session_id = m.session_id AND {scope.sql('sc')}
            WHERE m.ts >= %(t_from)s AND m.ts < %(t_to)s GROUP BY sc.hostname, sc.os_user""",
        params,
    ).fetchall()
    out: dict[tuple[str, str], dict] = {}
    blank = {"input": 0, "output": 0, "cacheCreation": 0, "cacheRead": 0, "total": 0, "costUsd": 0, "unpricedMessages": 0,
             "costAvailable": False, "costIncomplete": False, "messages": 0, "prompts": 0, "sessions": 0, "lastTs": None,
             "estimatedCostUsd": 0, "estimatedMessages": 0}
    for r in usage:
        out[(r["hostname"], r["os_user"])] = {"hostname": r["hostname"], "osUser": r["os_user"], **blank, **counts(r), "messages": n(r["messages"])}
    for r in activity:
        row = out.setdefault((r["hostname"], r["os_user"]), {"hostname": r["hostname"], "osUser": r["os_user"], **blank})
        row["prompts"] = n(r["prompts"])
        row["sessions"] = n(r["sessions"])
        row["lastTs"] = r["last_ts"].isoformat() if r["last_ts"] else None
    return sorted(out.values(), key=lambda x: (-x["total"], -x["messages"], x["hostname"].lower(), x["osUser"].lower()))
