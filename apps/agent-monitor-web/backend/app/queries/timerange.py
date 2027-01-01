"""時間範圍：今日／7 天／30 天／全部（同 AgentMonitor 的 time.ts，時區改由呼叫端提供）。"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

RANGE_KEYS = ("today", "7d", "30d", "all")


@dataclass(frozen=True)
class TimeRange:
    start: datetime
    end: datetime


def valid_timezone(name: str | None, default: str) -> str:
    """驗證 IANA 時區名稱；不合法時退回預設值。"""
    for candidate in (name, default):
        if not candidate:
            continue
        try:
            ZoneInfo(candidate)
            return candidate
        except (ZoneInfoNotFoundError, ValueError, OSError):
            continue
    return "UTC"


def resolve_range(key: str, tz_name: str, now: datetime | None = None) -> TimeRange:
    """[start, end)：「今日」為該時區當日 0 點至現在；7d／30d 含今日；上界多取 1 毫秒讓「現在」包含在內。"""
    tz = ZoneInfo(tz_name)
    now_local = (now or datetime.now(timezone.utc)).astimezone(tz)
    today = now_local.replace(hour=0, minute=0, second=0, microsecond=0)
    end = now_local + timedelta(milliseconds=1)
    if key == "today":
        return TimeRange(today, end)
    if key == "7d":
        return TimeRange(today - timedelta(days=6), end)
    if key == "30d":
        return TimeRange(today - timedelta(days=29), end)
    if key == "all":
        return TimeRange(datetime.fromtimestamp(0, timezone.utc), end)
    raise ValueError(f"不支援的範圍：{key}")
