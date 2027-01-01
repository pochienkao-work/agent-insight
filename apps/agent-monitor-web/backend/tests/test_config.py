import pytest

from app.config import ConfigError, load_settings

GOOD = {
    "AMW_DB_USER": "u",
    "AMW_DB_PASSWORD": "p",
    "AMW_SECRET_KEY": "x" * 32,
}


def test_load_ok_with_defaults():
    s = load_settings(dict(GOOD))
    assert s.db_port == 5433 and s.db_name == "agent_monitor" and s.default_timezone == "Asia/Taipei"
    assert s.cookie_secure is False


def test_missing_required_fails():
    env = dict(GOOD)
    del env["AMW_DB_PASSWORD"]
    with pytest.raises(ConfigError, match="AMW_DB_PASSWORD"):
        load_settings(env)


def test_placeholder_rejected():
    with pytest.raises(ConfigError):
        load_settings(dict(GOOD, AMW_DB_PASSWORD="change-me"))


def test_short_secret_rejected():
    with pytest.raises(ConfigError, match="AMW_SECRET_KEY"):
        load_settings(dict(GOOD, AMW_SECRET_KEY="short"))


def test_bad_port_rejected():
    with pytest.raises(ConfigError):
        load_settings(dict(GOOD, AMW_DB_PORT="abc"))
