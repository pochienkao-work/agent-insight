"""存取與異動稽核（FR-004）。寫入 web.coach_access_log。

原則：
- 個人層級資料的每次存取（含被拒絕的嘗試）都記錄；管理者對團隊、規則、權限的異動也記錄。
- detail 只放簡短結構化資訊，**不放對話內容或分數內容**。
- 稽核寫入失敗要讓整個請求失敗（不允許『沒有紀錄的存取』），因此不吞例外。
"""
from __future__ import annotations

import json

from fastapi import Request

from ..auth import CurrentUser
from ..db import dict_exec
from .identity import subject_code


def record(
    request: Request,
    actor: CurrentUser,
    action: str,
    *,
    allowed: bool = True,
    subject_user_id: int | None = None,
    detail: dict | None = None,
) -> None:
    code = subject_code(request.app.state.settings.secret_key, subject_user_id) if subject_user_id is not None else None
    with request.app.state.pools.write.connection() as conn:
        conn.execute(
            "INSERT INTO coach_access_log (actor_user_id, actor_account, action, allowed, subject_user_id, subject_code, detail) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb)",
            (actor.id, actor.account, action, allowed, subject_user_id, code, json.dumps(detail or {}, ensure_ascii=False)),
        )


def owner_of(request: Request, machine_key: str) -> int | None:
    """（電腦, 帳號）比對鍵目前歸屬的 Web 使用者 id。"""
    with request.app.state.pools.write.connection() as conn:
        row = conn.execute("SELECT user_id FROM user_machine WHERE lower(hostname) || '|' || lower(os_user) = %s", (machine_key,)).fetchone()
    return row[0] if row else None


def list_entries(request: Request, *, limit: int = 100, subject_user_id: int | None = None, action: str | None = None) -> list[dict]:
    with request.app.state.pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT id, at, actor_user_id, actor_account, action, allowed, subject_user_id, subject_code, detail "
            "FROM coach_access_log "
            "WHERE (%(s)s::bigint IS NULL OR subject_user_id = %(s)s) AND (%(a)s::text IS NULL OR action = %(a)s) "
            "ORDER BY at DESC, id DESC LIMIT %(n)s",
            {"s": subject_user_id, "a": action, "n": limit},
        ).fetchall()
    return [
        {
            "id": r["id"],
            "at": r["at"].isoformat(),
            "actor": r["actor_account"],
            "action": r["action"],
            "allowed": r["allowed"],
            "subjectCode": r["subject_code"],
            "detail": r["detail"],
        }
        for r in rows
    ]
