from datetime import datetime, timezone

import pytest

from app.queries.scope import Scope, identity_key
from app.queries.sessions import like_pattern, make_snippet
from app.queries.timerange import resolve_range, valid_timezone


def test_identity_key_case_insensitive():
    assert identity_key("RD32-NB", "User") == identity_key("rd32-nb", "USER") == "rd32-nb|user"


def test_scope_sql_variants():
    assert Scope().sql("s") == "true"
    assert "ANY(%(sc_keys)s::text[])" in Scope(keys=()).sql("s")
    full = Scope(keys=("a|b",), hostname="H", os_user="U", source="codex").sql("sc")
    assert full.count(" AND ") == 3 and "sc.source = %(sc_source)s" in full
    p = Scope(keys=("a|b",), hostname="H", os_user="U", source="codex").params()
    assert p == {"sc_keys": ["a|b"], "sc_host": "h", "sc_osuser": "u", "sc_source": "codex"}
    assert Scope(keys=()).params()["sc_keys"] == []  # 空集合＝看不到任何資料


def test_scope_source_helpers():
    s = Scope(keys=("x|y",), source="codex")
    assert s.with_source("all").source is None and s.with_source(None).source is None
    assert s.with_source("gemini").source == "gemini"
    assert s.without_source().source is None and s.without_source().keys == ("x|y",)


def test_resolve_range_taipei():
    now = datetime(2026, 10, 21, 5, 30, tzinfo=timezone.utc)  # 台北 13:30
    r = resolve_range("today", "Asia/Taipei", now)
    assert r.start.isoformat() == "2026-10-21T00:00:00+08:00"
    assert resolve_range("7d", "Asia/Taipei", now).start.isoformat() == "2026-10-15T00:00:00+08:00"
    assert resolve_range("30d", "Asia/Taipei", now).start.isoformat() == "2026-09-22T00:00:00+08:00"
    assert resolve_range("all", "UTC", now).start.year == 1970
    assert r.end > now
    with pytest.raises(ValueError):
        resolve_range("yesterday", "UTC", now)


def test_resolve_range_day_boundary_follows_timezone():
    now = datetime(2026, 10, 20, 18, 0, tzinfo=timezone.utc)  # UTC 仍是 10/20，台北已是 10/21 02:00
    assert resolve_range("today", "UTC", now).start.day == 20
    assert resolve_range("today", "Asia/Taipei", now).start.day == 21


def test_valid_timezone():
    assert valid_timezone("UTC", "Asia/Taipei") == "UTC"
    assert valid_timezone("bad/zone", "Asia/Taipei") == "Asia/Taipei"
    assert valid_timezone(None, "Asia/Taipei") == "Asia/Taipei"
    assert valid_timezone("bad", "alsobad") == "UTC"


def test_like_pattern_escapes():
    assert like_pattern("a%b_c\\d") == "%a\\%b\\_c\\\\d%"


def test_make_snippet():
    long = "x" * 200 + "NEEDLE" + "y" * 200
    s = make_snippet(long, "needle")
    assert "NEEDLE" in s and s.startswith("…") and s.endswith("…") and len(s) < 160
    assert make_snippet("短文字", "") == "短文字"
    assert make_snippet("a" * 300, "").endswith("…")
    assert make_snippet("line1\n\n  line2", "line2") == "line1 line2"
