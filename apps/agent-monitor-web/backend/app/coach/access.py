"""個人層級資料的授權（FR-004、D7、D14）：只有「本人」與「管理員」可讀。

所有 coach 的個人層級端點都必須經過 authorize_subject，避免各處自行判斷而漏掉：
- 本人（user.id == subject）：允許。
- 管理員：允許；對象不存在回 404。
- 其他一般使用者：一律 403（不論對象存在與否，避免洩漏使用者是否存在），並記錄一筆被拒絕的稽核。
每次允許的存取也記錄一筆稽核。
"""
from __future__ import annotations

from dataclasses import dataclass

from fastapi import HTTPException, Request

from ..auth import CurrentUser
from . import audit
from .identity import subject_code, user_exists


@dataclass(frozen=True)
class Subject:
    user_id: int
    code: str


def authorize_subject(request: Request, user: CurrentUser, subject_user_id: int, action: str, detail: dict | None = None) -> Subject:
    pools = request.app.state.pools
    if not user.is_admin and user.id != subject_user_id:
        audit.record(request, user, action, allowed=False, subject_user_id=subject_user_id, detail={"reason": "not-owner-or-admin"})
        raise HTTPException(status_code=403, detail="只有本人與系統管理者可以檢視個人資料")
    if user.is_admin and not user_exists(pools, subject_user_id):
        raise HTTPException(status_code=404, detail="找不到此使用者")
    audit.record(request, user, action, allowed=True, subject_user_id=subject_user_id, detail=detail)
    return Subject(user_id=subject_user_id, code=subject_code(request.app.state.settings.secret_key, subject_user_id))
