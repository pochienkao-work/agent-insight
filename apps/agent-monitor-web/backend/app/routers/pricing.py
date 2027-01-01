"""管理者：模型單價、單價對應、指令保存期限。全部需要 require_admin，異動寫稽核。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import auth, pricing
from ..auth import CurrentUser
from ..coach import audit

router = APIRouter(prefix="/admin/pricing", dependencies=[Depends(auth.require_admin)])

MAX_PRICE = 1_000_000


def _model_name(v: str) -> str:
    v = (v or "").strip()
    if not v or len(v) > 200 or any(ord(c) < 32 for c in v):
        raise ValueError("模型名稱不可為空、不可含控制字元，長度上限 200")
    return v


class PriceBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True, protected_namespaces=())

    model: str
    input_per_mtok: float = Field(alias="inputPerMtok", ge=0, le=MAX_PRICE, allow_inf_nan=False)
    output_per_mtok: float = Field(alias="outputPerMtok", ge=0, le=MAX_PRICE, allow_inf_nan=False)
    cache_write_per_mtok: float = Field(alias="cacheWritePerMtok", ge=0, le=MAX_PRICE, allow_inf_nan=False)
    cache_read_per_mtok: float = Field(alias="cacheReadPerMtok", ge=0, le=MAX_PRICE, allow_inf_nan=False)

    @field_validator("model")
    @classmethod
    def _name(cls, v: str) -> str:
        return _model_name(v)


class AliasBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True, protected_namespaces=())

    model: str
    priced_as: str | None = Field(default=None, alias="pricedAs")

    @field_validator("model")
    @classmethod
    def _name(cls, v: str) -> str:
        return _model_name(v)

    @field_validator("priced_as")
    @classmethod
    def _target(cls, v: str | None) -> str | None:
        return None if v is None else _model_name(v)


class RetentionBody(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    detail_days: int = Field(alias="detailDays", ge=1, le=3650, strict=True)


def _run(fn):
    try:
        return fn()
    except pricing.PricingError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except (pricing.PricingUnavailable, pricing.PricingConflict) as e:
        raise HTTPException(status_code=409, detail=str(e)) from e


@router.get("")
def get_pricing(request: Request) -> dict:
    return pricing.overview(request.app.state.pools)


@router.post("/prices")
def add_price(body: PriceBody, request: Request, user: CurrentUser = Depends(auth.require_admin)) -> dict:
    values = {f: getattr(body, f) for f in pricing.PRICE_FIELDS}
    out = _run(lambda: pricing.add_price(request.app.state.pools, body.model, values))
    if out["created"]:
        audit.record(request, user, "pricing_price_add", detail={"model": body.model, **values})
    return out


@router.post("/aliases")
def set_alias(body: AliasBody, request: Request, user: CurrentUser = Depends(auth.require_admin)) -> dict:
    out = _run(lambda: pricing.set_alias(request.app.state.pools, body.model, body.priced_as, user.account))
    if out["created"]:
        audit.record(request, user, "pricing_alias_set", detail={"model": body.model, "pricedAs": body.priced_as})
    return out


@router.put("/retention")
def set_retention(body: RetentionBody, request: Request, user: CurrentUser = Depends(auth.require_admin)) -> dict:
    before = _run(lambda: pricing.set_retention(request.app.state.pools, body.detail_days, user.account))
    audit.record(request, user, "detail_retention_set", detail={"from": before, "to": body.detail_days})
    return {"detailDays": body.detail_days}
