"""資料庫連線池：唯讀池（查詢 AgentMonitor 資料表）與寫入池（只寫 web schema）。"""
from __future__ import annotations

from dataclasses import dataclass

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import Settings

# AgentMonitor 資料表須已升級到的最低 migration 編號
MIN_AGENT_MONITOR_MIGRATION = 6


@dataclass
class Pools:
    read: ConnectionPool
    write: ConnectionPool

    def close(self) -> None:
        self.read.close()
        self.write.close()


def create_pools(settings: Settings) -> Pools:
    """唯讀池於連線層強制 default_transaction_read_only=on；寫入池的 search_path 指向 web。"""
    conninfo = settings.conninfo()
    read = ConnectionPool(
        conninfo,
        min_size=1,
        max_size=8,
        kwargs={"options": "-c default_transaction_read_only=on", "autocommit": True},
        open=False,
        name="amw-read",
    )
    write = ConnectionPool(
        conninfo,
        min_size=1,
        max_size=4,
        kwargs={"options": f"-c search_path={settings.web_schema},public"},
        open=False,
        name="amw-write",
    )
    read.open(wait=True, timeout=10)
    write.open(wait=True, timeout=10)
    return Pools(read=read, write=write)


def migration_number(version: str) -> int:
    """'006_claude_model_prices' → 6；無法解析時回傳 -1。"""
    head = version.split("_", 1)[0]
    return int(head) if head.isdigit() else -1


def agent_monitor_migration_level(pools: Pools) -> int:
    """回傳 AgentMonitor（public.schema_migrations）已套用的最高編號。"""
    with pools.read.connection() as conn:
        rows = conn.execute("SELECT version FROM public.schema_migrations").fetchall()
    return max((migration_number(r[0]) for r in rows), default=-1)


def dict_exec(conn, query, params=None):
    """以 dict 列執行查詢。用游標層級的 row_factory，避免改動連線池內共用連線的設定。"""
    return conn.cursor(row_factory=dict_row).execute(query, params)
