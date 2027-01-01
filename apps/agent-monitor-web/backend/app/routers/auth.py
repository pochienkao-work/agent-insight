from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from .. import auth, security
from ..auth import CurrentUser

router = APIRouter(prefix="/auth")


class LoginBody(BaseModel):
    account: str = Field(max_length=64)
    password: str = Field(max_length=security.MAX_PASSWORD_LENGTH)


class ChangePasswordBody(BaseModel):
    current_password: str = Field(alias="currentPassword", max_length=security.MAX_PASSWORD_LENGTH)
    new_password: str = Field(alias="newPassword", max_length=security.MAX_PASSWORD_LENGTH)

    model_config = {"populate_by_name": True}


def uses_default_password(user: CurrentUser) -> bool:
    """內建 admin 仍使用 AgentMonitor 程式預設密碼時為 True，供畫面提示盡快變更（只有管理者會計算，避免多餘的雜湊成本）。"""
    return user.is_admin and security.verify_hash(security.AGENT_MONITOR_DEFAULT_ADMIN_PASSWORD, user.password_hash)


def user_payload(user: CurrentUser) -> dict:
    return {
        "defaultPassword": uses_default_password(user),
        "id": user.id,
        "account": user.account,
        "displayName": user.display_name,
        "role": user.role,
        "machines": [{"hostname": m.hostname, "osUser": m.os_user} for m in user.machines],
    }


def _set_cookie(request: Request, response: Response, user: CurrentUser) -> None:
    s = request.app.state.settings
    token = security.sign_token(s.secret_key, user.id, security.password_stamp(user.password_hash), s.token_hours)
    response.set_cookie(
        auth.SESSION_COOKIE,
        token,
        max_age=s.token_hours * 3600,
        httponly=True,
        samesite="lax",
        secure=s.cookie_secure,
        path="/",
    )


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response) -> dict:
    user = auth.authenticate(request.app.state.pools, body.account, body.password)
    if user is None:
        # 不洩漏帳號是否存在，也不區分停用或密碼錯誤
        raise HTTPException(status_code=401, detail="帳號或密碼不正確")
    _set_cookie(request, response, user)
    return user_payload(user)


@router.post("/logout")
def logout(response: Response) -> dict:
    response.delete_cookie(auth.SESSION_COOKIE, path="/")
    return {"ok": True}


@router.get("/me")
def me(user: CurrentUser = Depends(auth.require_user)) -> dict:
    return user_payload(user)


@router.post("/password")
def change_password(
    body: ChangePasswordBody, request: Request, response: Response, user: CurrentUser = Depends(auth.require_user)
) -> dict:
    if not security.verify_hash(body.current_password, user.password_hash):
        raise HTTPException(status_code=400, detail="目前密碼不正確")
    try:
        new_password = auth.validate_new_password(body.new_password, body.current_password)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    pools = request.app.state.pools
    auth.set_password(pools, user.id, new_password)
    refreshed = auth.get_user_by_id(pools, user.id)
    assert refreshed is not None
    _set_cookie(request, response, refreshed)  # 本次工作階段延續；其他舊權杖因指紋改變而失效
    return {"ok": True}
