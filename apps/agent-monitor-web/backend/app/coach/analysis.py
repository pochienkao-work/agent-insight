"""分析核心（純讀取、確定性）：從 AgentMonitor 資料表（唯讀池）算出任務旗標、Coverage 與 Skill 三態。

- 只讀 public.session／message／message_part／tool_call；不寫入、不呼叫 LLM。
- 輸出排序固定，同資料＋同參數的結果逐位元一致（FR-005 可重現）。
- 任務暫等於 Session（D11）；期間以 session.first_ts 落在 [period_from, period_to) 為準。
- 子 Agent 對話由 Agent 派工產生，不是使用者行為：不列為任務、不計入 Coverage、指標、分數與 Skill 三態
  （用量與費用統計另由 queries 計算，照常計入）。
"""
from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime

from ..db import Pools, agent_monitor_migration_level, dict_exec
from ..queries.scope import identity_key
from . import feasibility

_SESSION_FEATURES_TEMPLATE = """
WITH sess AS (
  SELECT session_id, source, hostname, os_user, first_ts, last_ts
  FROM public.session
  WHERE first_ts >= %(f)s AND first_ts < %(t)s{not_sub}
),
msg AS (
  SELECT m.id, m.session_id, m.role, m.model, m.sidechain,
         EXISTS (SELECT 1 FROM public.message_part p WHERE p.message_id = m.id AND btrim(p.content) <> '') AS has_text,
         EXISTS (SELECT 1 FROM public.usage u WHERE u.message_id = m.id) AS has_usage
  FROM public.message m JOIN sess ON sess.session_id = m.session_id
),
tc AS (
  SELECT t.message_id, count(*) AS n, count(t.file_path) AS nf, count(t.skill_name) AS ns, {test_expr} AS nt
  FROM public.tool_call t JOIN msg ON msg.id = t.message_id
  GROUP BY t.message_id
),
gaps AS (
  -- 作用時長：相鄰訊息間隔 ≤ 30 分鐘才累計（閒置、跨日不算）
  SELECT session_id, coalesce(sum(extract(epoch FROM gap)) FILTER (WHERE gap <= interval '30 minutes'), 0)::int AS active_seconds
  FROM (
    SELECT m.session_id, m.ts - lag(m.ts) OVER (PARTITION BY m.session_id ORDER BY m.ts, m.id) AS gap
    FROM public.message m JOIN sess ON sess.session_id = m.session_id
  ) g
  GROUP BY session_id
),
last_msg AS (
  SELECT DISTINCT ON (m.session_id) m.session_id, m.role
  FROM public.message m JOIN sess ON sess.session_id = m.session_id
  WHERE NOT m.sidechain
  ORDER BY m.session_id, m.ts DESC, m.id DESC
)
SELECT sess.session_id, sess.source, sess.hostname, sess.os_user, sess.first_ts, sess.last_ts,
       count(msg.id) FILTER (WHERE msg.role = 'user' AND NOT msg.sidechain AND msg.has_text) AS user_turns,
       count(msg.id) FILTER (WHERE msg.role = 'assistant') AS assistant_msgs,
       count(msg.id) FILTER (WHERE msg.role = 'assistant' AND msg.has_text) AS assistant_text_msgs,
       coalesce(sum(tc.n), 0)::int AS tool_calls,
       coalesce(sum(tc.nf), 0)::int AS file_tool_calls,
       coalesce(bool_or(msg.role = 'assistant' AND msg.model IS NOT NULL), false) AS has_model,
       coalesce(bool_or(msg.role = 'assistant' AND msg.has_usage), false) AS has_usage,
       coalesce(sum(tc.ns), 0)::int AS skill_tool_calls,
       coalesce(sum(tc.nt), 0)::int AS test_tool_calls,
       mode() WITHIN GROUP (ORDER BY msg.model) FILTER (WHERE msg.role = 'assistant' AND msg.model IS NOT NULL AND msg.model <> '<synthetic>') AS primary_model,
       count(DISTINCT msg.model) FILTER (WHERE msg.role = 'assistant' AND msg.model IS NOT NULL AND msg.model <> '<synthetic>')::int AS models_used,
       max(gaps.active_seconds) AS active_seconds,
       max(last_msg.role) AS last_role
FROM sess
LEFT JOIN msg ON msg.session_id = sess.session_id
LEFT JOIN tc ON tc.message_id = msg.id
LEFT JOIN gaps ON gaps.session_id = sess.session_id
LEFT JOIN last_msg ON last_msg.session_id = sess.session_id
GROUP BY sess.session_id, sess.source, sess.hostname, sess.os_user, sess.first_ts, sess.last_ts
ORDER BY sess.session_id
"""

#: tool_call.action_kind 欄位由 AgentMonitor migration 007 加入；更舊的資料庫沒有這個欄位
ACTION_KIND_MIGRATION = 7
_TEST_EXPR_WITH_COLUMN = "count(t.action_kind) FILTER (WHERE t.action_kind IN ('test', 'lint', 'build'))"


#: session.is_subagent 由 AgentMonitor migration 008 加入
SUBAGENT_MIGRATION = 8


def session_features_sql(has_action_kind: bool, has_subagent: bool = False) -> str:
    return (_SESSION_FEATURES_TEMPLATE.replace("{test_expr}", _TEST_EXPR_WITH_COLUMN if has_action_kind else "0")
            .replace("{not_sub}", " AND NOT is_subagent" if has_subagent else ""))


def _without_subagents(sql: str, has_subagent: bool) -> str:
    return sql.replace("{not_sub}", " AND NOT s.is_subagent" if has_subagent else "")

_SKILL_CALLED_SQL = """
SELECT s.hostname, s.os_user, s.source, t.skill_name AS name, count(*)::int AS n
FROM public.tool_call t
JOIN public.message m ON m.id = t.message_id
JOIN public.session s ON s.session_id = m.session_id
WHERE t.skill_name IS NOT NULL AND s.first_ts >= %(f)s AND s.first_ts < %(t)s{not_sub}
GROUP BY s.hostname, s.os_user, s.source, t.skill_name
ORDER BY s.hostname, s.os_user, s.source, t.skill_name
"""

_SKILL_ATTRIBUTED_SQL = """
SELECT s.hostname, s.os_user, s.source, m.skill AS name, count(*)::int AS n
FROM public.message m
JOIN public.session s ON s.session_id = m.session_id
WHERE m.skill IS NOT NULL AND s.first_ts >= %(f)s AND s.first_ts < %(t)s{not_sub}
GROUP BY s.hostname, s.os_user, s.source, m.skill
ORDER BY s.hostname, s.os_user, s.source, m.skill
"""

_USER_TEXT_SQL = """
SELECT s.hostname, s.os_user, s.source, m.id, m.command,
       coalesce(string_agg(p.content, E'\\n' ORDER BY p.seq), '') AS text
FROM public.message m
JOIN public.session s ON s.session_id = m.session_id
LEFT JOIN public.message_part p ON p.message_id = m.id
WHERE m.role = 'user' AND NOT m.sidechain AND s.first_ts >= %(f)s AND s.first_ts < %(t)s
GROUP BY s.hostname, s.os_user, s.source, m.id, m.command
ORDER BY m.id
"""


@dataclass
class TaskFeature:
    user_id: int
    source: str
    session_id: str
    started_at: datetime | None
    ended_at: datetime | None
    user_turns: int
    assistant_msgs: int
    assistant_text_msgs: int
    tool_calls: int
    file_tool_calls: int
    flags: dict[str, bool]
    last_role: str | None = None
    active_seconds: int | None = None
    primary_model: str | None = None
    models_used: int = 0


@dataclass
class AnalysisResult:
    tasks: list[TaskFeature] = field(default_factory=list)
    #: (user_id, source, behavior) → (observable_sessions, total_sessions)
    coverage: dict[tuple[int, str, str], tuple[int, int]] = field(default_factory=dict)
    #: (user_id, source, 資料類別) → (observable_sessions, total_sessions)
    data_coverage: dict[tuple[int, str, str], tuple[int, int]] = field(default_factory=dict)
    #: (user_id, source, skill) → [called_calls, attributed_msgs, mentioned_msgs]
    skills: dict[tuple[int, str, str], list[int]] = field(default_factory=dict)
    stats: dict = field(default_factory=dict)
    #: 資料集最新的 session 時間（判斷『已閒置』的基準，使結果不隨執行時間改變）
    as_of: datetime | None = None


def _flags(user_turns: int, assistant_text_msgs: int, tool_calls: int, file_tool_calls: int, has_model: bool,
           has_usage: bool = False, skill_tool_calls: int = 0, test_tool_calls: int = 0) -> dict[str, bool]:
    return {
        "f_user": user_turns >= 1,
        "f_multi": user_turns >= 2,
        "f_asst": assistant_text_msgs >= 1,
        "f_tool": tool_calls >= 1,
        "f_file": file_tool_calls >= 1,
        "f_model": has_model,
        "f_usage": has_usage,
        "f_skill": skill_tool_calls >= 1,
        "f_test": test_tool_calls >= 1,
    }


def _mention_pattern(name: str) -> re.Pattern[str]:
    return re.compile(rf"(?<![A-Za-z0-9_-]){re.escape(name)}(?![A-Za-z0-9_-])", re.IGNORECASE)


def compute_coverage(tasks: list[TaskFeature]) -> dict[tuple[int, str, str], tuple[int, int]]:
    """分母＝(使用者, 來源) 的任務數（皆已保證 f_user）；分子＝滿足該行為所需旗標、且該來源可能有此類資料的任務數。
    未知的來源代號（不在靜態矩陣內）視為可能有資料，只看旗標。"""
    totals: dict[tuple[int, str], int] = defaultdict(int)
    obs: dict[tuple[int, str, str], int] = defaultdict(int)
    for t in tasks:
        totals[(t.user_id, t.source)] += 1
        for b in feasibility.BEHAVIORS:
            # 該來源根本沒有這類資料（靜態判斷為『不可』）時，不論旗標為何都不算可觀測：
            # 否則只要 session 有 tool_call／文字就會顯示 100%，造成『資料充足』的錯覺（真實資料驗證時發現）。
            if b.source_detectability().get(t.source) == feasibility.NO:
                continue
            if feasibility.observable(t.flags, b.requires):
                obs[(t.user_id, t.source, b.key)] += 1
    out: dict[tuple[int, str, str], tuple[int, int]] = {}
    for (uid, src), total in sorted(totals.items()):
        for b in feasibility.BEHAVIORS:
            out[(uid, src, b.key)] = (obs.get((uid, src, b.key), 0), total)
    return out


def compute_data_coverage(tasks: list[TaskFeature], skip: frozenset[str] = frozenset()) -> dict[tuple[int, str, str], tuple[int, int]]:
    """資料類別 Coverage：分母與 compute_coverage 相同（(使用者, 來源) 的任務數）；
    分子＝滿足該類別所需旗標、且該來源靜態上可能有此類資料的任務數（來源不支援者一律為 0，避免顯示『資料充足』的錯覺）。
    skip：這一批次根本無法計算的類別（例如 AgentMonitor 資料庫尚未升級、沒有對應欄位）——不寫入任何列，
    避免把『沒計算』誤當成『沒觀察到』。"""
    totals: dict[tuple[int, str], int] = defaultdict(int)
    obs: dict[tuple[int, str, str], int] = defaultdict(int)
    for t in tasks:
        totals[(t.user_id, t.source)] += 1
        for c in feasibility.DATA_CATEGORIES:
            if c.key in skip or c.source_detectability().get(t.source) == feasibility.NO:
                continue
            if feasibility.observable(t.flags, c.requires):
                obs[(t.user_id, t.source, c.key)] += 1
    out: dict[tuple[int, str, str], tuple[int, int]] = {}
    for (uid, src), total in sorted(totals.items()):
        for c in feasibility.DATA_CATEGORIES:
            if c.key not in skip:
                out[(uid, src, c.key)] = (obs.get((uid, src, c.key), 0), total)
    return out


def analyze(pools: Pools, identity_to_user: dict[str, int], period_from: datetime, period_to: datetime) -> AnalysisResult:
    """讀取期間內的資料並計算。identity_to_user：identity_key → Web 使用者 id（FR-006 合併後的對應）。"""
    params = {"f": period_from, "t": period_to}
    res = AnalysisResult()
    unmapped_sessions = 0
    unmapped_ids: set[str] = set()
    excluded_no_user = 0
    sessions_in_period = 0

    # 測試／建置事件需要 AgentMonitor migration 007 的 tool_call.action_kind；資料庫較舊時整個類別不計算（不寫入任何列）
    try:
        level = agent_monitor_migration_level(pools)
    except Exception:  # noqa: BLE001 - 查不到版本時保守處理：視為沒有該欄位，不讓整個批次失敗
        level = -1
    has_action_kind = level >= ACTION_KIND_MIGRATION
    has_subagent = level >= SUBAGENT_MIGRATION
    with pools.read.connection() as conn:
        rows = dict_exec(conn, session_features_sql(has_action_kind, has_subagent), params).fetchall()
        called = dict_exec(conn, _without_subagents(_SKILL_CALLED_SQL, has_subagent), params).fetchall()
        attributed = dict_exec(conn, _without_subagents(_SKILL_ATTRIBUTED_SQL, has_subagent), params).fetchall()
        texts = dict_exec(conn, _USER_TEXT_SQL, params).fetchall()

    for r in rows:
        sessions_in_period += 1
        key = identity_key(r["hostname"], r["os_user"])
        uid = identity_to_user.get(key)
        if uid is None:
            unmapped_sessions += 1
            unmapped_ids.add(key)
            continue
        flags = _flags(r["user_turns"], r["assistant_text_msgs"], r["tool_calls"], r["file_tool_calls"], r["has_model"],
                       r["has_usage"], r["skill_tool_calls"], r["test_tool_calls"])
        if not flags["f_user"]:
            excluded_no_user += 1  # 沒有任何 user 文字的 session 不計入分母（feasibility-matrix §5）
            continue
        res.tasks.append(
            TaskFeature(
                user_id=uid, source=r["source"], session_id=r["session_id"], started_at=r["first_ts"], ended_at=r["last_ts"],
                user_turns=r["user_turns"], assistant_msgs=r["assistant_msgs"], assistant_text_msgs=r["assistant_text_msgs"],
                tool_calls=r["tool_calls"], file_tool_calls=r["file_tool_calls"], flags=flags,
                last_role=r["last_role"], active_seconds=r["active_seconds"], primary_model=r["primary_model"], models_used=r["models_used"] or 0,
            )
        )
    res.tasks.sort(key=lambda t: (t.user_id, t.source, t.session_id))
    res.coverage = compute_coverage(res.tasks)
    res.data_coverage = compute_data_coverage(res.tasks, frozenset() if has_action_kind else frozenset({"test_event"}))

    # ---- Skill 三態（被呼叫／被歸屬／被提及；安裝無來源） ----
    def slot(row) -> list[int] | None:
        uid = identity_to_user.get(identity_key(row["hostname"], row["os_user"]))
        return None if uid is None else res.skills.setdefault((uid, row["source"], row["name"]), [0, 0, 0])

    for r in called:
        s = slot(r)
        if s is not None:
            s[0] += r["n"]
    for r in attributed:
        s = slot(r)
        if s is not None:
            s[1] += r["n"]
    names = sorted({k[2] for k in res.skills})
    patterns = {n: _mention_pattern(n) for n in names}
    lowered = {n.lower(): n for n in names}
    for r in texts:
        uid = identity_to_user.get(identity_key(r["hostname"], r["os_user"]))
        if uid is None:
            continue
        text = r["text"] or ""
        hit: set[str] = set()
        cmd = (r["command"] or "").strip().lstrip("/").lower()
        if cmd in lowered:
            hit.add(lowered[cmd])
        for n, pat in patterns.items():
            if n not in hit and pat.search(text):
                hit.add(n)
        for n in hit:
            res.skills.setdefault((uid, r["source"], n), [0, 0, 0])[2] += 1

    users = {t.user_id for t in res.tasks}
    by_source: dict[str, int] = defaultdict(int)
    for t in res.tasks:
        by_source[t.source] += 1
    with pools.read.connection() as conn:
        as_of = conn.execute("SELECT max(last_ts) FROM public.session").fetchone()[0]
    res.as_of = as_of
    res.stats = {
        "sessionsInPeriod": sessions_in_period,
        "tasks": len(res.tasks),
        "users": len(users),
        "excludedNoUserText": excluded_no_user,
        "unmappedSessions": unmapped_sessions,
        "unmappedIdentities": len(unmapped_ids),
        "tasksBySource": dict(sorted(by_source.items())),
        "skillRows": len(res.skills),
        "testEventsAvailable": has_action_kind,
    }
    return res
