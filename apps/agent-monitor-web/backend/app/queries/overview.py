"""今日總覽（同 AgentMonitor 的 overview.ts）與管理者的全體統計。"""
from __future__ import annotations

from datetime import datetime, timezone

from . import sessions as q_sessions
from . import stats as q_stats
from .scope import Scope
from .timerange import resolve_range

TOP_PROJECTS = 5
RECENT_SESSIONS = 5


def get_overview(conn, scope: Scope, tz: str, now: datetime | None = None) -> dict:
    """今日總覽：「今日」為該時區 0 點至現在；最近 session 不限於今日。"""
    now = now or datetime.now(timezone.utc)
    rng = resolve_range("today", tz, now)
    tokens = q_stats.get_token_stats(conn, rng, scope)
    return {
        "generatedAt": now.isoformat(),
        "timezone": tz,
        "tokens": tokens["totals"],
        "bySource": tokens["bySource"],
        "noTokenSources": tokens["noTokenSources"],
        "topProjects": q_stats.get_project_stats(conn, rng, scope, TOP_PROJECTS),
        "skills": q_stats.get_skill_stats(conn, rng, scope),
        "hourly": q_stats.get_hourly_stats(conn, rng, tz, scope)["series"],
        "recentSessions": q_sessions.list_sessions(conn, scope, tz, "all", RECENT_SESSIONS, 0, None, now),
    }


def _add(acc: dict, row: dict) -> None:
    for k in ("input", "output", "cacheCreation", "cacheRead", "total", "costUsd", "unpricedMessages", "messages", "prompts", "sessions", "estimatedCostUsd", "estimatedMessages"):
        acc[k] = acc.get(k, 0) + row.get(k, 0)
    acc["costAvailable"] = acc.get("costAvailable", False) or row.get("costAvailable", False)
    acc["costIncomplete"] = acc.get("costIncomplete", False) or row.get("costIncomplete", False)
    last = row.get("lastTs")
    if last and (acc.get("lastTs") is None or last > acc["lastTs"]):
        acc["lastTs"] = last
    acc.setdefault("lastTs", None)


def get_admin_summary(
    conn, scope: Scope, tz: str, range_key: str, owners: dict[str, tuple[int, str]], now: datetime | None = None
) -> dict:
    """管理者的全體統計：所有統計項目的全體彙總，加上依 Web 使用者、依電腦、依 Agent 來源的拆分。
    owners：以（電腦, 帳號）比對鍵對應到（Web 使用者 id, 帳號）；沒有對應者歸入「未對應」。"""
    from .scope import identity_key

    rng = resolve_range(range_key, tz, now)
    tokens = q_stats.get_token_stats(conn, rng, scope)
    identities = q_stats.get_identity_stats(conn, rng, scope)

    by_user: dict[tuple[int | None, str], dict] = {}
    by_machine: dict[str, dict] = {}
    for row in identities:
        owner = owners.get(identity_key(row["hostname"], row["osUser"]))
        ukey = (owner[0], owner[1]) if owner else (None, "")
        u = by_user.setdefault(ukey, {"userId": ukey[0], "account": ukey[1] or None, "machines": 0})
        u["machines"] += 1
        _add(u, row)
        m = by_machine.setdefault(row["hostname"].lower(), {"hostname": row["hostname"], "osUsers": 0})
        m["osUsers"] += 1
        _add(m, row)

    def order(rows):
        return sorted(rows, key=lambda x: (-x.get("total", 0), -x.get("messages", 0)))

    return {
        "range": tokens["range"],
        "timezone": tz,
        "tokens": tokens["totals"],
        "byModel": tokens["byModel"],
        "bySource": tokens["bySource"],
        "noTokenSources": tokens["noTokenSources"],
        "byUser": order(by_user.values()),
        "byMachine": order(by_machine.values()),
        "identities": [
            {**r, "owner": (owners.get(identity_key(r["hostname"], r["osUser"])) or (None, None))[1]} for r in identities
        ],
        "topProjects": q_stats.get_project_stats(conn, rng, scope, 10),
        "skills": q_stats.get_skill_stats(conn, rng, scope),
        "hourly": q_stats.get_hourly_stats(conn, rng, tz, scope),
    }
