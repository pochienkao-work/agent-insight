from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI

from .config import Settings, load_settings
from . import auth, migrate
from .coach import batch as coach_batch
from .coach import ai_analysis as coach_ai_analysis
from .coach import rules as coach_rules
from .db import create_pools
from .routers import admin as admin_router
from .routers import admin_stats as admin_stats_router
from .routers import auth as auth_router
from .routers import coach as coach_router
from .routers import coach_admin as coach_admin_router
from .routers import coach_engine as coach_engine_router
from .routers import coach_evidence as coach_evidence_router
from .routers import coach_profile as coach_profile_router
from .routers import coach_recs as coach_recs_router
from .routers import coach_reports as coach_reports_router
from .routers import coach_ai as coach_ai_router
from .routers import coach_review as coach_review_router
from .routers import coach_skills as coach_skills_router
from .routers import coach_trends as coach_trends_router
from .routers import coach_scores as coach_scores_router
from .routers import data as data_router
from .routers import health
from .routers import pricing as pricing_router


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.settings = settings
        if settings.auto_migrate:
            migrate.apply_pending(settings)
        app.state.pools = create_pools(settings)
        auth.seed_admin(app.state.pools)
        coach_rules.seed_default_rule_set(app.state.pools)
        coach_batch.fail_stale_runs(app.state.pools)
        coach_ai_analysis.fail_stale_runs(app.state.pools)
        scheduler = None
        if settings.coach_scheduler:
            scheduler = asyncio.create_task(coach_batch.scheduler_loop(app.state.pools, settings))
        try:
            yield
        finally:
            if scheduler is not None:
                scheduler.cancel()
            app.state.pools.close()

    app = FastAPI(title="Agent Monitor Web", lifespan=lifespan)

    @app.middleware("http")
    async def no_store(request, call_next):
        """API 回應含個人與組織的使用資料：禁止瀏覽器與中介快取（含登出後按「上一頁」的快取還原）。"""
        response = await call_next(request)
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response
    app.include_router(health.router, prefix="/api")
    app.include_router(auth_router.router, prefix="/api")
    app.include_router(admin_router.router, prefix="/api")
    app.include_router(admin_stats_router.router, prefix="/api")
    app.include_router(data_router.router, prefix="/api")
    app.include_router(pricing_router.router, prefix="/api")
    app.include_router(coach_admin_router.router, prefix="/api")
    app.include_router(coach_engine_router.router, prefix="/api")
    app.include_router(coach_router.router, prefix="/api")
    app.include_router(coach_evidence_router.router, prefix="/api")
    app.include_router(coach_scores_router.router, prefix="/api")
    app.include_router(coach_review_router.router, prefix="/api")
    app.include_router(coach_profile_router.router, prefix="/api")
    app.include_router(coach_recs_router.user_router, prefix="/api")
    app.include_router(coach_recs_router.admin_router, prefix="/api")
    app.include_router(coach_skills_router.user_router, prefix="/api")
    app.include_router(coach_skills_router.admin_router, prefix="/api")
    app.include_router(coach_reports_router.user_router, prefix="/api")
    app.include_router(coach_reports_router.admin_router, prefix="/api")
    app.include_router(coach_ai_router.user_router, prefix="/api")
    app.include_router(coach_ai_router.admin_router, prefix="/api")
    app.include_router(coach_trends_router.user_router, prefix="/api")
    app.include_router(coach_trends_router.admin_router, prefix="/api")
    return app


def app_factory() -> FastAPI:
    """uvicorn --factory app.main:app_factory"""
    return create_app()
