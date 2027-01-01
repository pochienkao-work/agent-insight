"""AgentInsight Ingest Service。只寫 public 資料表，不接觸 web schema；日誌不記錄 Token 與請求內容。"""
from __future__ import annotations

import hashlib
import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from psycopg.conninfo import make_conninfo
from psycopg_pool import ConnectionPool, PoolTimeout
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from . import db
from .auth import Identity, TokenStore
from .models import MAX_MESSAGES, Batch

log = logging.getLogger("ingest")
MAX_BYTES = 10 * 1024 * 1024


def conninfo_from_env() -> str:
    e = os.environ
    return make_conninfo(
        host=e.get("AMW_INGEST_DB_HOST", "127.0.0.1"),
        port=e.get("AMW_INGEST_DB_PORT", "5432"),
        dbname=e.get("AMW_INGEST_DB_NAME", "agent_monitor"),
        user=e.get("AMW_INGEST_DB_USER", "amw_ingest"),
        password=e["AMW_INGEST_DB_PASSWORD"],
        connect_timeout="5",
    )


def error(status: int, message: str) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status)


def create_app(conninfo: str, tokens: TokenStore) -> FastAPI:
    pool = ConnectionPool(conninfo, min_size=0, max_size=8, timeout=10, open=False)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        pool.open()
        yield
        pool.close()

    app = FastAPI(title="AgentInsight Ingest", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def no_store(request: Request, call_next):
        """回應含使用資料與單價：禁止用戶端與中介快取（與 Web 後端一致）。"""
        response = await call_next(request)
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    def authenticate(request: Request) -> Identity | None:
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        return tokens.verify(token.strip()) if scheme.lower() == "bearer" and token.strip() else None

    @app.get("/api/ingest/health")
    def health():
        return {"status": "ok"}

    @app.get("/api/ingest/pricing")
    def pricing(request: Request):
        if authenticate(request) is None:
            return error(401, "Token 無效或已過期")
        try:
            with pool.connection() as conn:
                data = db.read_pricing(conn)
        except (psycopg.Error, PoolTimeout) as e:
            log.error("讀取單價失敗：%s", type(e).__name__)
            return error(503, "資料庫暫時無法使用")
        version = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()[:16]
        return {"version": version, "generatedAt": datetime.now(timezone.utc).isoformat(), **data}

    def store(body: bytes, who: Identity) -> JSONResponse:
        try:
            raw = json.loads(body)
            if isinstance(raw, dict) and isinstance(raw.get("messages"), list) and len(raw["messages"]) > MAX_MESSAGES:
                return error(413, f"每批最多 {MAX_MESSAGES} 則訊息")
            batch = Batch.model_validate(raw)
        except ValidationError as e:
            # 只回欄位位置與錯誤類型，不回傳內容
            detail = [{"loc": ".".join(map(str, x["loc"])), "type": x["type"]} for x in e.errors()[:20]]
            return JSONResponse({"error": "格式錯誤", "detail": detail}, status_code=422)
        except (ValueError, RecursionError):
            return error(422, "不是有效的 JSON")
        if (batch.hostname, batch.os_user) != (who.hostname, who.os_user):
            return error(403, "身分與 Token 綁定不符")
        try:
            with pool.connection() as conn:
                db.write_batch(conn, batch, who)
        except db.Forbidden as e:
            return error(409, str(e))
        except db.Invalid as e:
            return error(422, str(e))
        except (psycopg.errors.DataError, psycopg.errors.IntegrityError) as e:
            log.warning("批次資料不被資料庫接受：%s", type(e).__name__)
            return error(422, "資料不符合資料庫限制")
        except (psycopg.Error, PoolTimeout) as e:
            log.error("寫入失敗：%s", type(e).__name__)
            return error(503, "資料庫暫時無法使用")
        return JSONResponse({"accepted": len(batch.messages)})

    @app.post("/api/ingest/batch")
    async def batch(request: Request):
        who = authenticate(request)
        if who is None:
            return error(401, "Token 無效或已過期")
        body = bytearray()
        async for chunk in request.stream():
            body += chunk
            if len(body) > MAX_BYTES:
                return error(413, "批次過大")
        return await run_in_threadpool(store, bytes(body), who)

    return app


def app_factory() -> FastAPI:
    logging.basicConfig(level=logging.INFO)
    return create_app(conninfo_from_env(), TokenStore(Path(os.environ.get("INGEST_TOKENS_FILE", "/run/ingest/tokens.json"))))
