import dataclasses
import uuid

import psycopg
import pytest
from psycopg import sql

from app import migrate


@pytest.fixture()
def test_settings(settings):
    """每個測試用獨立的暫時 schema，測完刪除，不碰真正的 web schema。"""
    s = dataclasses.replace(settings, web_schema=f"web_t_{uuid.uuid4().hex[:10]}")
    yield s
    with psycopg.connect(s.conninfo(), autocommit=True) as conn:
        conn.execute(sql.SQL("DROP SCHEMA IF EXISTS {} CASCADE").format(sql.Identifier(s.web_schema)))


def test_apply_creates_tables_and_is_idempotent(test_settings):
    first = migrate.apply_pending(test_settings)
    expected = ["001_init", "002_coach_foundation", "003_coach_run_coverage", "004_coach_evidence", "005_coach_metrics_scores", "006_coach_profile", "007_coach_recommendation", "008_coach_skill", "009_coach_report", "010_coach_snapshot", "011_coach_data_coverage", "012_coach_ai_analysis", "013_coach_rules_exclude_subagent"]
    assert first == expected
    assert migrate.apply_pending(test_settings) == []
    st = migrate.status(test_settings)
    assert st["applied"] == expected and st["pending"] == []
    with psycopg.connect(test_settings.conninfo(), autocommit=True) as conn:
        names = {
            r[0]
            for r in conn.execute(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = %s", (test_settings.web_schema,)
            )
        }
    assert {"app_user", "user_machine", "schema_migrations", "coach_team", "coach_team_member", "coach_access_log"} <= names


def test_coach_constraints(test_settings):
    migrate.apply_pending(test_settings)
    s = test_settings
    with psycopg.connect(s.conninfo(), autocommit=True, options=f"-c search_path={s.web_schema}") as conn:
        uid = conn.execute("INSERT INTO app_user (account, password_hash, role) VALUES ('Alice', 'h', 'user') RETURNING id").fetchone()[0]
        tid = conn.execute("INSERT INTO coach_team (name) VALUES ('研發一組') RETURNING id").fetchone()[0]
        with pytest.raises(psycopg.errors.UniqueViolation):  # 團隊名稱不分大小寫唯一
            conn.execute("INSERT INTO coach_team (name) VALUES ('研發一組')")
        with pytest.raises(psycopg.errors.CheckViolation):  # 名稱不得有前後空白
            conn.execute("INSERT INTO coach_team (name) VALUES (' x')")
        with pytest.raises(psycopg.errors.CheckViolation):  # 結束日必須晚於開始日
            conn.execute(
                "INSERT INTO coach_team_member (team_id, user_id, valid_from, valid_to) VALUES (%s, %s, '2026-02-01', '2026-02-01')",
                (tid, uid),
            )
        conn.execute("INSERT INTO coach_team_member (team_id, user_id, valid_from) VALUES (%s, %s, '2026-01-01')", (tid, uid))
        with pytest.raises(psycopg.errors.UniqueViolation):  # 同一人同一團隊不得同時有兩筆「目前有效」
            conn.execute("INSERT INTO coach_team_member (team_id, user_id, valid_from) VALUES (%s, %s, '2026-03-01')", (tid, uid))
        conn.execute("INSERT INTO coach_access_log (actor_account, action) VALUES ('admin', 'x')")
        conn.execute("DELETE FROM app_user WHERE id = %s", (uid,))  # 成員隨使用者刪除
        assert conn.execute("SELECT count(*) FROM coach_team_member").fetchone()[0] == 0
        # 稽核不隨使用者刪除而消失（不設 FK）
        assert conn.execute("SELECT count(*) FROM coach_access_log").fetchone()[0] == 1


def test_does_not_touch_public(settings, test_settings):
    with psycopg.connect(settings.conninfo(), autocommit=True) as conn:
        before = {r[0] for r in conn.execute("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")}
    migrate.apply_pending(test_settings)
    with psycopg.connect(settings.conninfo(), autocommit=True) as conn:
        after = {r[0] for r in conn.execute("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")}
    assert before == after


def test_constraints(test_settings):
    migrate.apply_pending(test_settings)
    s = test_settings
    with psycopg.connect(s.conninfo(), autocommit=True, options=f"-c search_path={s.web_schema}") as conn:
        uid = conn.execute(
            "INSERT INTO app_user (account, password_hash, role) VALUES ('Alice', 'h', 'user') RETURNING id"
        ).fetchone()[0]
        with pytest.raises(psycopg.errors.UniqueViolation):  # 帳號不分大小寫唯一
            conn.execute("INSERT INTO app_user (account, password_hash, role) VALUES ('ALICE', 'h', 'user')")
        with pytest.raises(psycopg.errors.CheckViolation):  # 角色限制
            conn.execute("INSERT INTO app_user (account, password_hash, role) VALUES ('bob', 'h', 'boss')")
        conn.execute("INSERT INTO user_machine (user_id, hostname, os_user) VALUES (%s, 'RD32-NB', 'User')", (uid,))
        with pytest.raises(psycopg.errors.UniqueViolation):  # (電腦, 帳號) 全域唯一、不分大小寫
            conn.execute("INSERT INTO user_machine (user_id, hostname, os_user) VALUES (%s, 'rd32-nb', 'user')", (uid,))
        with pytest.raises(psycopg.errors.CheckViolation):  # 不得有前後空白
            conn.execute("INSERT INTO user_machine (user_id, hostname, os_user) VALUES (%s, ' x', 'u')", (uid,))
        conn.execute("DELETE FROM app_user WHERE id = %s", (uid,))  # 對應隨使用者刪除
        assert conn.execute("SELECT count(*) FROM user_machine").fetchone()[0] == 0


def test_failed_migration_rolls_back(test_settings, tmp_path):
    (tmp_path / "001_bad.sql").write_text("CREATE TABLE t1 (a int); SELECT 1/0;", encoding="utf-8")
    with pytest.raises(psycopg.errors.DivisionByZero):
        migrate.apply_pending(test_settings, directory=tmp_path)
    st = migrate.status(test_settings, directory=tmp_path)
    assert st["applied"] == [] and st["pending"] == ["001_bad"]
