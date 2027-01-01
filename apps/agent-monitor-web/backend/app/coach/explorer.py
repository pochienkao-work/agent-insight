"""Evidence Explorer（FR-105）：依使用者／期間／行為／Agent 瀏覽證據，並可跳到原始訊息。

- 只讀。個人層級：呼叫端必須已通過 access.authorize_subject（本人／管理員）。
- 『跳到原始訊息』會再次驗證該訊息所屬 session 的（電腦, 帳號）確實屬於該使用者（縱深防禦），不屬於一律當作找不到。
- 原始訊息內容為 AgentMonitor 寫入前已遮罩的文字（message_part.content），與既有『提問歷史』顯示的內容相同；工具呼叫只有名稱／檔案路徑／Skill 名稱（沒有指令內容與結果）。
"""
from __future__ import annotations

from datetime import datetime

from ..db import Pools, dict_exec
from ..queries.scope import identity_key
from . import batch, feasibility

MAX_PAGE = 200
SOURCE_TEXT_LIMIT = 4000

_BEHAVIOR_LABEL = {b.key: b.label for b in feasibility.BEHAVIORS}


def _item(r: dict) -> dict:
    return {
        "id": r["id"], "behavior": r["behavior"], "label": _BEHAVIOR_LABEL.get(r["behavior"], r["behavior"]),
        "source": r["source"], "sessionId": r["session_id"], "turnId": r["turn_id"], "evidenceType": r["evidence_type"],
        "observation": r["observation"], "confidence": float(r["confidence"]), "detector": r["detector"], "ruleKey": r["rule_key"],
        "ts": r["ts"].isoformat() if r["ts"] else None, "hasMessage": r["message_id"] is not None, "hasTool": r["tool_use_id"] is not None,
        "sessionTitle": r["title"],
    }


def list_evidence(
    pools: Pools,
    user_id: int,
    *,
    behavior: str | None = None,
    source: str | None = None,
    detector: str | None = None,
    min_confidence: float | None = None,
    ts_from: datetime | None = None,
    ts_to: datetime | None = None,
    limit: int = 50,
    offset: int = 0,
) -> dict:
    limit = max(1, min(int(limit), MAX_PAGE))
    offset = max(0, int(offset))
    run_id = batch.latest_succeeded_run_id(pools)
    out = {"run": batch.get_run(pools, run_id) if run_id is not None else None, "total": 0, "limit": limit, "offset": offset, "items": [], "facets": {}}
    if run_id is None:
        return out
    params = {"run": run_id, "u": user_id, "b": behavior, "s": source, "d": detector, "c": min_confidence, "f": ts_from, "t": ts_to, "lim": limit, "off": offset}
    where = (
        "e.run_id = %(run)s AND e.user_id = %(u)s "
        "AND (%(b)s::text IS NULL OR e.behavior = %(b)s) AND (%(s)s::text IS NULL OR e.source = %(s)s) "
        "AND (%(d)s::text IS NULL OR e.detector = %(d)s) AND (%(c)s::numeric IS NULL OR e.confidence >= %(c)s) "
        "AND (%(f)s::timestamptz IS NULL OR coalesce(e.ts, k.started_at) >= %(f)s) AND (%(t)s::timestamptz IS NULL OR coalesce(e.ts, k.started_at) < %(t)s)"
    )
    frm = "FROM coach_evidence e LEFT JOIN coach_task k ON k.run_id = e.run_id AND k.session_id = e.session_id"
    with pools.write.connection() as conn:
        out["total"] = conn.execute(f"SELECT count(*) {frm} WHERE {where}", params).fetchone()[0]
        rows = dict_exec(
            conn,
            f"SELECT e.id, e.behavior, e.source, e.session_id, e.turn_id, e.evidence_type, e.observation, e.confidence, e.detector, e.rule_key, "
            f"e.ts, e.message_id, e.tool_use_id, NULL::text AS title {frm} WHERE {where} "
            f"ORDER BY coalesce(e.ts, k.started_at) DESC NULLS LAST, e.id DESC LIMIT %(lim)s OFFSET %(off)s",
            params,
        ).fetchall()
        # 篩選面向：以『不含該面向本身篩選』的條件統計，方便使用者看到各選項還有多少筆
        base = (
            "e.run_id = %(run)s AND e.user_id = %(u)s "
            "AND (%(c)s::numeric IS NULL OR e.confidence >= %(c)s) "
            "AND (%(f)s::timestamptz IS NULL OR coalesce(e.ts, k.started_at) >= %(f)s) AND (%(t)s::timestamptz IS NULL OR coalesce(e.ts, k.started_at) < %(t)s)"
        )
        facets = {}
        for key, col in (("behavior", "behavior"), ("source", "source"), ("detector", "detector")):
            others = " AND ".join(
                c for c, k2 in (("(%(b)s::text IS NULL OR e.behavior = %(b)s)", "behavior"), ("(%(s)s::text IS NULL OR e.source = %(s)s)", "source"),
                                ("(%(d)s::text IS NULL OR e.detector = %(d)s)", "detector")) if k2 != key
            )
            facets[key] = {
                r[0]: r[1]
                for r in conn.execute(f"SELECT e.{col}, count(*) {frm} WHERE {base} AND {others} GROUP BY e.{col} ORDER BY e.{col}", params).fetchall()
            }
    with pools.read.connection() as rconn:
        titles = {}
        sids = sorted({r["session_id"] for r in rows})
        if sids:
            titles = {r["session_id"]: r["title"] for r in dict_exec(rconn, "SELECT session_id, title FROM public.session WHERE session_id = ANY(%s)", (sids,)).fetchall()}
    for r in rows:
        r["title"] = titles.get(r["session_id"])
    out["items"] = [_item(r) for r in rows]
    out["facets"] = facets
    return out


class SourceNotFound(LookupError):
    pass


def evidence_source(pools: Pools, user_id: int, evidence_id: int) -> dict:
    """某筆證據的原始訊息（已遮罩）與同一則訊息的工具呼叫。找不到或不屬於該使用者 → SourceNotFound。"""
    with pools.write.connection() as conn:
        ev = dict_exec(
            conn,
            "SELECT id, run_id, user_id, source, session_id, message_id, tool_use_id, behavior, observation, confidence, detector "
            "FROM coach_evidence WHERE id = %s AND user_id = %s",
            (evidence_id, user_id),
        ).fetchone()
        if ev is None:
            raise SourceNotFound("找不到此證據")
        machines = dict_exec(conn, "SELECT hostname, os_user FROM user_machine WHERE user_id = %s", (user_id,)).fetchall()
    keys = {identity_key(m["hostname"], m["os_user"]) for m in machines}
    base = {"evidenceId": ev["id"], "behavior": ev["behavior"], "observation": ev["observation"], "confidence": float(ev["confidence"]),
            "detector": ev["detector"], "sessionId": ev["session_id"], "source": ev["source"], "message": None, "tools": [], "context": []}
    if ev["message_id"] is None:
        return base  # session_pattern：沒有單一來源訊息
    with pools.read.connection() as conn:
        m = dict_exec(
            conn,
            "SELECT m.id, m.session_id, m.external_id, m.role, m.ts, m.model, m.skill, m.command, m.sidechain, s.hostname, s.os_user, s.title, "
            "       coalesce((SELECT string_agg(p.content, E'\\n' ORDER BY p.seq) FROM public.message_part p WHERE p.message_id = m.id), '') AS text "
            "FROM public.message m JOIN public.session s ON s.session_id = m.session_id WHERE m.id = %s",
            (ev["message_id"],),
        ).fetchone()
        if m is None or identity_key(m["hostname"], m["os_user"]) not in keys:
            raise SourceNotFound("找不到原始訊息")  # 訊息不存在，或（異常情況）不屬於這位使用者
        tools = dict_exec(
            conn, "SELECT tool_use_id, name, file_path, skill_name FROM public.tool_call WHERE message_id = %s ORDER BY tool_use_id", (m["id"],)
        ).fetchall()
        neighbors = dict_exec(
            conn,
            "SELECT m2.id, m2.role, m2.ts, left(coalesce((SELECT string_agg(p.content, E'\\n' ORDER BY p.seq) FROM public.message_part p WHERE p.message_id = m2.id), ''), 300) AS text "
            "FROM public.message m2 WHERE m2.session_id = %s AND m2.id <> %s AND NOT m2.sidechain AND m2.ts BETWEEN %s - interval '10 minutes' AND %s + interval '10 minutes' "
            "ORDER BY m2.ts, m2.id LIMIT 6",
            (m["session_id"], m["id"], m["ts"], m["ts"]),
        ).fetchall()
    text = m["text"]
    base["message"] = {
        "id": m["id"], "role": m["role"], "ts": m["ts"].isoformat(), "model": m["model"], "skill": m["skill"], "command": m["command"],
        "sidechain": m["sidechain"], "sessionTitle": m["title"], "text": text[:SOURCE_TEXT_LIMIT], "truncated": len(text) > SOURCE_TEXT_LIMIT,
    }
    base["tools"] = [
        {"toolUseId": t["tool_use_id"], "name": t["name"], "filePath": t["file_path"], "skill": t["skill_name"], "isEvidence": t["tool_use_id"] == ev["tool_use_id"]}
        for t in tools
    ]
    base["context"] = [{"id": n["id"], "role": n["role"], "ts": n["ts"].isoformat(), "text": n["text"]} for n in neighbors]
    return base
