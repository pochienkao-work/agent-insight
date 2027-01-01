"""查詢範圍（單一入口）。

AgentMonitor 的範圍是「這台電腦＋這個使用者」；Web 版改為（電腦, 帳號）集合：
- 一般使用者：只能是自己對應的（電腦, 帳號）。沒有任何對應時結果為空，**絕不退化成全部**。
- 管理者：預設全部，可再用使用者／電腦／帳號縮小。
電腦名稱與帳號比對不分大小寫（假設 A8）。來源 Agent 可再限定。
"""
from __future__ import annotations

from dataclasses import dataclass

ALL_SOURCES = "all"

# 來源代碼的顯示順序（同 AgentMonitor 的 SOURCE_ORDER）
SOURCE_ORDER = ["claude-code", "codex", "gemini", "antigravity", "copilot"]


def source_rank(source: str) -> int:
    return SOURCE_ORDER.index(source) if source in SOURCE_ORDER else len(SOURCE_ORDER)


def identity_key(hostname: str, os_user: str) -> str:
    """（電腦, 帳號）的比對鍵；兩者在 Windows 皆不分大小寫，且都不會含 '|'。"""
    return f"{hostname.lower()}|{os_user.lower()}"


@dataclass(frozen=True)
class Scope:
    #: None＝不限（僅管理者）；list＝只允許這些（電腦, 帳號）；空 list＝什麼都看不到
    keys: tuple[str, ...] | None = None
    hostname: str | None = None
    os_user: str | None = None
    source: str | None = None

    def with_source(self, source: str | None) -> "Scope":
        src = None if (source is None or source == ALL_SOURCES) else source
        return Scope(self.keys, self.hostname, self.os_user, src)

    def without_source(self) -> "Scope":
        return Scope(self.keys, self.hostname, self.os_user, None)

    def params(self) -> dict:
        return {
            "sc_keys": list(self.keys) if self.keys is not None else [],
            "sc_host": self.hostname.lower() if self.hostname else None,
            "sc_osuser": self.os_user.lower() if self.os_user else None,
            "sc_source": self.source,
        }

    def sql(self, alias: str) -> str:
        """產生掛在 session／project 別名上的條件；對應參數由 params() 提供（具名參數）。"""
        parts: list[str] = []
        if self.keys is not None:
            parts.append(f"(lower({alias}.hostname) || '|' || lower({alias}.os_user)) = ANY(%(sc_keys)s::text[])")
        if self.hostname:
            parts.append(f"lower({alias}.hostname) = %(sc_host)s")
        if self.os_user:
            parts.append(f"lower({alias}.os_user) = %(sc_osuser)s")
        if self.source:
            parts.append(f"{alias}.source = %(sc_source)s")
        return " AND ".join(parts) if parts else "true"
