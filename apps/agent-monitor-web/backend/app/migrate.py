"""Web schema 的 migration 機制。

- 檔案：backend/migrations/NNN_名稱.sql，依檔名排序套用；檔案內不寫 schema 前綴。
- 每個檔案各在一個交易內執行（先 SET LOCAL search_path 到目標 schema），成功後寫入 <schema>.schema_migrations。
- 以 advisory lock 避免多個程序同時套用。
- 只在目標 schema 內建立物件，不更動 public（AgentMonitor）。

獨立指令：python -m app.migrate [status|apply]
"""
from __future__ import annotations

import sys
from pathlib import Path

import psycopg
from psycopg import sql

from .config import Settings, load_settings

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"
_LOCK_KEY = 7_203_117_001  # 任意固定整數，僅用於 advisory lock


def list_migration_files(directory: Path = MIGRATIONS_DIR) -> list[Path]:
    return sorted(p for p in directory.glob("[0-9][0-9][0-9]_*.sql"))


def _ensure_schema(conn: psycopg.Connection, schema: str) -> None:
    conn.execute(sql.SQL("CREATE SCHEMA IF NOT EXISTS {}").format(sql.Identifier(schema)))
    conn.execute(
        sql.SQL(
            "CREATE TABLE IF NOT EXISTS {}.schema_migrations ("
            "version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
        ).format(sql.Identifier(schema))
    )


def applied_versions(conn: psycopg.Connection, schema: str) -> list[str]:
    exists = conn.execute("SELECT to_regclass(%s)", (f"{schema}.schema_migrations",)).fetchone()[0]
    if exists is None:
        return []
    rows = conn.execute(
        sql.SQL("SELECT version FROM {}.schema_migrations ORDER BY version").format(sql.Identifier(schema))
    ).fetchall()
    return [r[0] for r in rows]


def apply_pending(settings: Settings, directory: Path = MIGRATIONS_DIR) -> list[str]:
    """套用尚未套用的 migration，回傳本次新套用的版本清單。"""
    schema = settings.web_schema
    newly: list[str] = []
    with psycopg.connect(settings.conninfo()) as conn:
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (_LOCK_KEY,))
        _ensure_schema(conn, schema)
        done = set(applied_versions(conn, schema))
        conn.commit()
        for path in list_migration_files(directory):
            version = path.stem
            if version in done:
                continue
            with conn.transaction():
                conn.execute(sql.SQL("SET LOCAL search_path TO {}").format(sql.Identifier(schema)))
                conn.execute(path.read_text(encoding="utf-8"))
                conn.execute(
                    sql.SQL("INSERT INTO {}.schema_migrations (version) VALUES (%s)").format(sql.Identifier(schema)),
                    (version,),
                )
            newly.append(version)
    return newly


def status(settings: Settings, directory: Path = MIGRATIONS_DIR) -> dict:
    with psycopg.connect(settings.conninfo(), autocommit=True) as conn:
        done = applied_versions(conn, settings.web_schema)
    files = [p.stem for p in list_migration_files(directory)]
    return {"schema": settings.web_schema, "applied": done, "pending": [v for v in files if v not in done]}


def main(argv: list[str]) -> int:
    cmd = argv[1] if len(argv) > 1 else "status"
    settings = load_settings()
    if cmd == "apply":
        newly = apply_pending(settings)
        print(f"已套用至 {settings.db_host}:{settings.db_port}/{settings.db_name} 的 schema {settings.web_schema}：{newly or '（無新增）'}")
    elif cmd == "status":
        print(status(settings))
    else:
        print("用法：python -m app.migrate [status|apply]")
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
