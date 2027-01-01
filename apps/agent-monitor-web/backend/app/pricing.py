"""模型單價、單價對應與指令保存期限（plan antigravity-source-20261203）。

這是 Web 對 AgentMonitor（public）資料表**僅有的寫入**（決策 D1，資料庫角色只授與以下權限）：
- public.model_price、public.model_alias：只新增版本，不修改、不刪除。
- public.retention_setting：調整保存天數。
- public.purge_tool_call_detail()：只清除超過保存期限的指令／參數欄位。
"""
from __future__ import annotations

from datetime import datetime, timezone

import psycopg

from .db import Pools, dict_exec

#: 第一筆單價／對應從最早時間生效，才能涵蓋歷史資料；之後的變更以變更當下為起點
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
PRICE_FIELDS = ("input_per_mtok", "output_per_mtok", "cache_write_per_mtok", "cache_read_per_mtok")
PURGE_INTERVAL_SECONDS = 3600

NOT_UPGRADED = "AgentMonitor 資料庫尚未升級到 migration 009，請由資料庫管理者升級。"
NOT_GRANTED = "Web 的資料庫角色尚未取得單價維護權限，請由資料庫管理者執行 db/grant-antigravity-detail.sql。"

_CAPABILITY_SQL = """
SELECT to_regclass('public.model_alias') IS NOT NULL AND to_regclass('public.retention_setting') IS NOT NULL AS upgraded,
       coalesce(has_table_privilege(to_regclass('public.model_price'), 'INSERT'), false)
   AND coalesce(has_table_privilege(to_regclass('public.model_alias'), 'INSERT'), false)
   AND coalesce(has_table_privilege(to_regclass('public.model_alias'), 'SELECT'), false)
   AND coalesce(has_table_privilege(to_regclass('public.retention_setting'), 'UPDATE'), false) AS granted
"""


class PricingError(ValueError):
    """輸入不合法。"""


class PricingUnavailable(RuntimeError):
    """資料庫尚未升級或未授權，無法維護。"""


class PricingConflict(RuntimeError):
    pass


def unavailable_reason(conn) -> str | None:
    r = dict_exec(conn, _CAPABILITY_SQL).fetchone()
    if not r["upgraded"]:
        return NOT_UPGRADED
    return None if r["granted"] else NOT_GRANTED


def _require(conn) -> None:
    reason = unavailable_reason(conn)
    if reason:
        raise PricingUnavailable(reason)


def _price(r: dict) -> dict:
    return {
        "id": r["id"], "model": r["model"], "inputPerMtok": float(r["input_per_mtok"]), "outputPerMtok": float(r["output_per_mtok"]),
        "cacheWritePerMtok": float(r["cache_write_per_mtok"]), "cacheReadPerMtok": float(r["cache_read_per_mtok"]),
        "effectiveFrom": r["effective_from"].isoformat(),
    }


def overview(pools: Pools) -> dict:
    aliases: list[dict] = []
    retention = None
    with pools.read.connection() as conn:
        reason = unavailable_reason(conn)
        prices = dict_exec(conn, "SELECT * FROM public.model_price ORDER BY model, effective_from DESC").fetchall()
        used = {r["model"] for r in dict_exec(
            conn, "SELECT DISTINCT model FROM public.message WHERE model IS NOT NULL AND model <> '<synthetic>' AND role = 'assistant'")}
        if reason != NOT_UPGRADED:
            try:
                aliases = dict_exec(conn, "SELECT model, priced_as, effective_from, created_by FROM public.model_alias ORDER BY model, effective_from DESC").fetchall()
                retention = dict_exec(conn, "SELECT detail_days, updated_at, updated_by FROM public.retention_setting WHERE id = 1").fetchone()
            except psycopg.errors.InsufficientPrivilege:
                reason = NOT_GRANTED
    by_model: dict[str, list[dict]] = {}
    for r in prices:
        by_model.setdefault(r["model"], []).append(_price(r))
    alias_by_model: dict[str, list[dict]] = {}
    for a in aliases:
        alias_by_model.setdefault(a["model"], []).append(
            {"pricedAs": a["priced_as"], "effectiveFrom": a["effective_from"].isoformat(), "createdBy": a["created_by"]})
    models = []
    for name in sorted(set(by_model) | used | set(alias_by_model)):
        history = by_model.get(name, [])
        ah = alias_by_model.get(name, [])
        models.append({
            "model": name, "current": history[0] if history else None, "history": history, "hasUsage": name in used,
            "pricedAs": None if history else (ah[0]["pricedAs"] if ah else None), "aliasHistory": ah,
        })
    return {
        "writable": reason is None,
        "reason": reason,
        "models": models,
        "retention": None if retention is None else {
            "detailDays": retention["detail_days"], "updatedAt": retention["updated_at"].isoformat(), "updatedBy": retention["updated_by"]},
    }


def add_price(pools: Pools, model: str, values: dict[str, float], now: datetime | None = None) -> dict:
    """新增單價版本；與目前單價完全相同時不新增。口徑同 AgentMonitor 的 savePrice。"""
    with pools.write.connection() as conn:
        _require(conn)
        latest = dict_exec(conn, "SELECT * FROM public.model_price WHERE model = %s ORDER BY effective_from DESC LIMIT 1", (model,)).fetchone()
        if latest and all(float(latest[f]) == values[f] for f in PRICE_FIELDS):
            return {"created": False, "price": _price(latest)}
        effective = (now or datetime.now(timezone.utc)) if latest else EPOCH
        try:
            row = dict_exec(
                conn,
                "INSERT INTO public.model_price (model, input_per_mtok, output_per_mtok, cache_write_per_mtok, cache_read_per_mtok, effective_from) "
                "VALUES (%s, %s, %s, %s, %s, %s) RETURNING *",
                (model, *(values[f] for f in PRICE_FIELDS), effective),
            ).fetchone()
        except psycopg.errors.UniqueViolation as e:
            raise PricingConflict("同一時間已有另一筆單價版本，請重試") from e
        return {"created": True, "price": _price(row)}


def set_alias(pools: Pools, model: str, priced_as: str | None, created_by: str, now: datetime | None = None) -> dict:
    """設定（或以 None 取消）單價對應；每次變更新增一筆版本。"""
    with pools.write.connection() as conn:
        _require(conn)
        latest = conn.execute("SELECT priced_as FROM public.model_alias WHERE model = %s ORDER BY effective_from DESC LIMIT 1", (model,)).fetchone()
        if (latest[0] if latest else None) == priced_as:
            return {"created": False}
        if priced_as is not None:
            if priced_as == model:
                raise PricingError("不可對應到模型本身")
            if conn.execute("SELECT 1 FROM public.model_price WHERE model = %s LIMIT 1", (model,)).fetchone():
                raise PricingError("此模型已有本身的單價，不需要對應")
            if not conn.execute("SELECT 1 FROM public.model_price WHERE model = %s LIMIT 1", (priced_as,)).fetchone():
                raise PricingError("對應目標必須是已設定單價的模型")
        effective = (now or datetime.now(timezone.utc)) if latest else EPOCH
        try:
            conn.execute("INSERT INTO public.model_alias (model, priced_as, effective_from, created_by) VALUES (%s, %s, %s, %s)",
                         (model, priced_as, effective, created_by))
        except psycopg.errors.UniqueViolation as e:
            raise PricingConflict("同一時間已有另一筆對應版本，請重試") from e
        return {"created": True}


def set_retention(pools: Pools, days: int, updated_by: str) -> int:
    """調整保存天數；回傳調整前的天數。超過期限的指令由下一次清除作業移除（無法復原）。"""
    with pools.write.connection() as conn:
        _require(conn)
        before = conn.execute("SELECT detail_days FROM public.retention_setting WHERE id = 1").fetchone()[0]
        conn.execute("UPDATE public.retention_setting SET detail_days = %s, updated_at = now(), updated_by = %s WHERE id = 1", (days, updated_by))
        return before


def purge_expired(pools: Pools) -> int | None:
    """清除超過保存期限的指令／參數；資料庫未升級或未授權時回傳 None。"""
    with pools.write.connection() as conn:
        ok = conn.execute(
            "SELECT coalesce(has_function_privilege(to_regprocedure('public.purge_tool_call_detail()'), 'EXECUTE'), false)").fetchone()[0]
        if not ok:
            return None
        return conn.execute("SELECT public.purge_tool_call_detail()").fetchone()[0]


_last_purge: dict[int, float] = {}


def purge_tick(pools: Pools, now_seconds: float) -> int | None:
    """排程用：每小時最多清除一次。"""
    last = _last_purge.get(id(pools))
    if last is not None and now_seconds - last < PURGE_INTERVAL_SECONDS:
        return None
    _last_purge[id(pools)] = now_seconds
    return purge_expired(pools)
