"""寫入 public 資料表。衝突處理與 AgentMonitor ingest.ts 相同，因此兩個用戶端並存也不重複。"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import psycopg

from .auth import Identity
from .models import Batch


class Forbidden(Exception):
    """資料屬於其他使用者或電腦。"""


class Invalid(Exception):
    """批次內部參照不一致。"""


def clean(value: str | None) -> str | None:
    """PostgreSQL 不接受 NUL 字元與孤立代理字元。"""
    if value is None:
        return None
    return value.replace("\x00", "").encode("utf-8", "replace").decode("utf-8")


def _ownership(cur: psycopg.Cursor, batch: Batch, who: Identity) -> None:
    sessions = [clean(s.session_id) for s in batch.sessions]
    cur.execute(
        "SELECT 1 FROM public.session WHERE session_id = ANY(%s) AND (hostname, os_user) <> (%s, %s) LIMIT 1",
        (sessions, who.hostname, who.os_user),
    )
    if cur.fetchone():
        raise Forbidden("session 屬於其他使用者")
    tools = [clean(t.tool_use_id) for m in batch.messages for t in m.tool_calls]
    cur.execute(
        """SELECT 1 FROM public.tool_call t JOIN public.message m ON m.id = t.message_id
           JOIN public.session s ON s.session_id = m.session_id
           WHERE t.tool_use_id = ANY(%s) AND (s.hostname, s.os_user) <> (%s, %s) LIMIT 1""",
        (tools, who.hostname, who.os_user),
    )
    if cur.fetchone():
        raise Forbidden("tool_call 屬於其他使用者")


def write_batch(conn: psycopg.Connection, batch: Batch, who: Identity) -> None:
    """整批一個交易。"""
    project_keys = {(p.source, p.folder_key) for p in batch.projects}
    session_ids = {s.session_id for s in batch.sessions}
    if any((s.source, s.folder_key) not in project_keys for s in batch.sessions):
        raise Invalid("session 參照的專案不在批次內")
    if any(m.session_id not in session_ids for m in batch.messages):
        raise Invalid("message 參照的 session 不在批次內")

    with conn.transaction(), conn.cursor() as cur:
        _ownership(cur, batch, who)

        projects: dict[tuple[str, str], int] = {}
        for p in sorted(batch.projects, key=lambda p: (p.source, p.folder_key)):
            cur.execute(
                """INSERT INTO public.project (folder_key, display_path, source, os_user, hostname) VALUES (%s,%s,%s,%s,%s)
                   ON CONFLICT (hostname, os_user, source, folder_key)
                   DO UPDATE SET display_path = COALESCE(project.display_path, excluded.display_path)
                   RETURNING id""",
                (clean(p.folder_key), clean(p.display_path), p.source, who.os_user, who.hostname),
            )
            projects[(p.source, p.folder_key)] = cur.fetchone()[0]

        for s in sorted(batch.sessions, key=lambda s: s.session_id):
            cur.execute(
                """INSERT INTO public.session (session_id, project_id, title, title_origin, first_ts, last_ts, source,
                                               os_user, hostname, is_subagent, parent_session_id, agent_name)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                   ON CONFLICT (session_id) DO UPDATE SET
                     title = CASE WHEN excluded.title IS NULL
                                    OR (session.title_origin = 'custom' AND excluded.title_origin IS DISTINCT FROM 'custom')
                                  THEN session.title ELSE excluded.title END,
                     title_origin = CASE WHEN excluded.title IS NULL
                                    OR (session.title_origin = 'custom' AND excluded.title_origin IS DISTINCT FROM 'custom')
                                  THEN session.title_origin ELSE excluded.title_origin END,
                     first_ts = LEAST(session.first_ts, excluded.first_ts),
                     last_ts = GREATEST(session.last_ts, excluded.last_ts),
                     is_subagent = session.is_subagent OR excluded.is_subagent,
                     parent_session_id = COALESCE(excluded.parent_session_id, session.parent_session_id),
                     agent_name = COALESCE(excluded.agent_name, session.agent_name)""",
                (clean(s.session_id), projects[(s.source, s.folder_key)], clean(s.title), s.title_origin, s.first_ts, s.last_ts,
                 s.source, who.os_user, who.hostname, s.is_subagent, clean(s.parent_session_id), clean(s.agent_name)),
            )
            # 上面的檢查之後才被他人建立的 session：衝突時不得沿用
            cur.execute("SELECT hostname, os_user FROM public.session WHERE session_id = %s", (clean(s.session_id),))
            if cur.fetchone() != (who.hostname, who.os_user):
                raise Forbidden("session 屬於其他使用者")

        cur.execute("SELECT detail_days FROM public.retention_setting WHERE id = 1")
        row = cur.fetchone()
        cutoff = datetime.now(timezone.utc) - timedelta(days=row[0] if row else 180)

        for m in sorted(batch.messages, key=lambda m: (m.session_id, m.external_id)):
            cur.execute(
                """INSERT INTO public.message (session_id, external_id, role, ts, model, skill, request_id, command, sidechain, source)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                   ON CONFLICT (session_id, external_id) DO UPDATE SET
                     ts = LEAST(message.ts, excluded.ts),
                     model = COALESCE(message.model, excluded.model),
                     skill = COALESCE(message.skill, excluded.skill),
                     request_id = COALESCE(message.request_id, excluded.request_id),
                     command = COALESCE(message.command, excluded.command),
                     sidechain = message.sidechain OR excluded.sidechain
                   RETURNING id""",
                (clean(m.session_id), clean(m.external_id), m.role, m.ts, clean(m.model), clean(m.skill), clean(m.request_id),
                 clean(m.command), m.sidechain, m.source),
            )
            message_id = cur.fetchone()[0]

            if m.usage and m.model != "<synthetic>":
                # Antigravity 的用量會逐步累加，較大值覆蓋；其他來源以第一次寫入為準
                conflict = (
                    """DO UPDATE SET input_tokens = GREATEST(usage.input_tokens, excluded.input_tokens),
                         output_tokens = GREATEST(usage.output_tokens, excluded.output_tokens),
                         cache_read_tokens = GREATEST(usage.cache_read_tokens, excluded.cache_read_tokens)"""
                    if m.source == "antigravity"
                    else "DO NOTHING"
                )
                cur.execute(
                    f"""INSERT INTO public.usage (message_id, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens)
                        VALUES (%s,%s,%s,%s,%s) ON CONFLICT (message_id) {conflict}""",
                    (message_id, m.usage.input, m.usage.output, m.usage.cache_creation, m.usage.cache_read),
                )

            for t in m.tool_calls:
                cur.execute(
                    """INSERT INTO public.tool_call (tool_use_id, message_id, name, file_path, skill_name, action_kind, input_text)
                       VALUES (%s,%s,%s,%s,%s,%s,%s)
                       ON CONFLICT (tool_use_id) DO UPDATE
                         SET file_path = COALESCE(tool_call.file_path, excluded.file_path),
                             action_kind = COALESCE(tool_call.action_kind, excluded.action_kind),
                             input_text = COALESCE(tool_call.input_text, excluded.input_text)
                         WHERE (tool_call.file_path IS NULL AND excluded.file_path IS NOT NULL)
                            OR (tool_call.action_kind IS NULL AND excluded.action_kind IS NOT NULL)
                            OR (tool_call.input_text IS NULL AND excluded.input_text IS NOT NULL)""",
                    (clean(t.tool_use_id), message_id, clean(t.name), clean(t.file_path), clean(t.skill_name), t.action_kind,
                     # 超過保存期限的參數不寫入，避免把已清除的內容寫回
                     clean(t.input_text) if m.ts >= cutoff else None),
                )
                # 預檢之後才被他人建立的 tool_call：衝突時不得沿用，整批回滾
                cur.execute(
                    """SELECT s.hostname, s.os_user FROM public.tool_call t JOIN public.message m ON m.id = t.message_id
                       JOIN public.session s ON s.session_id = m.session_id WHERE t.tool_use_id = %s""",
                    (clean(t.tool_use_id),),
                )
                if cur.fetchone() != (who.hostname, who.os_user):
                    raise Forbidden("tool_call 屬於其他使用者")

            for part in m.parts:
                cur.execute(
                    "INSERT INTO public.message_part (message_id, line_uuid, content) VALUES (%s,%s,%s) ON CONFLICT (message_id, line_uuid) DO NOTHING",
                    (message_id, clean(part.line_uuid), clean(part.content)),
                )

        # 子 Agent 對話的訊息一律不算使用者提問（含其他用戶端先前寫入的）
        children = [clean(s.session_id) for s in batch.sessions if s.is_subagent]
        if children:
            cur.execute("UPDATE public.message SET sidechain = true WHERE session_id = ANY(%s) AND NOT sidechain", (children,))


def read_pricing(conn: psycopg.Connection) -> dict:
    iso = lambda d: d.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            "SELECT model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, currency, effective_from "
            "FROM public.model_price ORDER BY model, effective_from"
        )
        prices = [
            {"model": r[0], "inputPerMtok": str(r[1]), "outputPerMtok": str(r[2]), "cacheWritePerMtok": str(r[3]),
             "cacheReadPerMtok": str(r[4]), "currency": r[5], "effectiveFrom": iso(r[6])}
            for r in cur.fetchall()
        ]
        cur.execute("SELECT model, priced_as, effective_from FROM public.model_alias ORDER BY model, effective_from")
        aliases = [{"model": r[0], "pricedAs": r[1], "effectiveFrom": iso(r[2])} for r in cur.fetchall()]
        cur.execute("SELECT detail_days FROM public.retention_setting WHERE id = 1")
        row = cur.fetchone()
    return {"prices": prices, "aliases": aliases, "retention": {"detailDays": row[0] if row else 180}}
