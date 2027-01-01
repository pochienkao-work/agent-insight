import psycopg
from fastapi.testclient import TestClient

from app.db import create_pools, migration_number
from app.main import create_app


def test_migration_number():
    assert migration_number("006_claude_model_prices") == 6
    assert migration_number("abc") == -1


def test_health_ok(settings):
    with TestClient(create_app(settings)) as client:
        r = client.get("/api/health")
    body = r.json()
    assert r.status_code == 200
    assert body["status"] == "ok" and body["read"] and body["write"]
    assert body["agentMonitorMigration"] >= 6
    assert body["webMigrationsPending"] == []


def test_read_pool_rejects_writes(settings):
    pools = create_pools(settings)
    try:
        with pools.read.connection() as conn:
            try:
                conn.execute("CREATE TEMP TABLE _x (a int)")
                raised = False
            except psycopg.errors.ReadOnlySqlTransaction:
                raised = True
        assert raised, "唯讀池必須拒絕寫入"
    finally:
        pools.close()
