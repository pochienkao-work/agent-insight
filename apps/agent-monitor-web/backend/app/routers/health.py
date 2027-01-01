from __future__ import annotations

from fastapi import APIRouter, Request

from .. import migrate
from ..db import MIN_AGENT_MONITOR_MIGRATION, agent_monitor_migration_level

router = APIRouter()


@router.get("/health")
def health(request: Request) -> dict:
    """檢查唯讀池、寫入池與 AgentMonitor 資料庫版本。"""
    pools = request.app.state.pools
    result: dict = {"status": "ok", "read": False, "write": False, "agentMonitorMigration": None, "webMigrationsPending": None}
    try:
        with pools.read.connection() as conn:
            conn.execute("SELECT 1")
            result["read"] = True
        with pools.write.connection() as conn:
            conn.execute("SELECT 1")
            result["write"] = True
        result["webMigrationsPending"] = migrate.status(request.app.state.settings)["pending"]
        level = agent_monitor_migration_level(pools)
        result["agentMonitorMigration"] = level
        if level < MIN_AGENT_MONITOR_MIGRATION:
            result["status"] = "error"
            result["message"] = (
                f"AgentMonitor 資料庫版本過舊（目前 {level}，需要 ≥ {MIN_AGENT_MONITOR_MIGRATION}）；"
                "請由管理者升級 AgentMonitor 資料庫。"
            )
    except Exception as e:  # noqa: BLE001 - 健康檢查需回報任何連線錯誤，但不洩漏連線字串
        result["status"] = "error"
        result["message"] = f"資料庫連線失敗：{type(e).__name__}"
    return result
