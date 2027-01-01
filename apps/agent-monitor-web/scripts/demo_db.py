"""建立／刪除端到端驗證與截圖用的示範資料庫 amw_demo（AgentMonitor 表結構＋backend/tests/seed.py 的去識別化假資料）。
不碰開發資料庫的真實資料。
用法：backend/.venv/Scripts/python scripts/demo_db.py create|drop（需要環境變數 AMW_DB_USER／AMW_DB_PASSWORD）"""
import os
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))
import psycopg  # noqa: E402
from psycopg import sql  # noqa: E402

from app.config import load_settings  # noqa: E402
from tests import seed  # noqa: E402

NAME = "amw_demo"
MIGRATIONS = BACKEND.parents[1] / "agent-monitor" / "src" / "main" / "db" / "migrations"

s = load_settings({**os.environ, "AMW_SECRET_KEY": "x" * 32})
cmd = sys.argv[1]
with psycopg.connect(s.conninfo(), autocommit=True) as admin:
    admin.execute("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s AND pid <> pg_backend_pid()", (NAME,))
    admin.execute(sql.SQL("DROP DATABASE IF EXISTS {}").format(sql.Identifier(NAME)))
    if cmd == "create":
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(NAME)))
if cmd == "create":
    import dataclasses

    d = dataclasses.replace(s, db_name=NAME)
    with psycopg.connect(d.conninfo()) as conn:
        for path in sorted(MIGRATIONS.glob("*.sql")):
            with conn.transaction():
                conn.execute("SELECT set_config('agentmonitor.os_user','seed',true), set_config('agentmonitor.hostname','SEED',true)")
                if path.name.startswith("001"):
                    conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())")
                conn.execute(path.read_text(encoding="utf-8"))
                conn.execute("INSERT INTO schema_migrations (version) VALUES (%s) ON CONFLICT DO NOTHING", (path.stem,))
        seed.seed(conn)
        conn.commit()
    print("demo db created")
else:
    print("demo db dropped")
