"""評分單位的身分：以 Web 使用者（app_user）為單位，合併其全部（電腦, 帳號）對應（FR-006、D13）。

- 合併：一位使用者可有多組（電腦, 帳號），資料一律合併計算；比對不分大小寫（沿用 scope.identity_key）。
- 未對應：AgentMonitor 資料庫中出現、但沒有任何 Web 使用者對應的（電腦, 帳號）不納入個人評分，另列清單供管理者處理。
- 代號：對外（報告、證據、稽核）使用去識別化代號，不直接使用帳號。代號由金鑰 HMAC 產生，固定但無法反推 id。
"""
from __future__ import annotations

import hashlib
import hmac

from ..db import Pools, dict_exec
from ..queries.scope import Scope, identity_key

CODE_PREFIX = "U-"
_CODE_HEX_LEN = 10


def subject_code(secret_key: str, user_id: int) -> str:
    """去識別化代號，例如 U-3f9a1c07be。同一金鑰、同一使用者永遠相同；換金鑰則代號全部改變。"""
    digest = hmac.new(secret_key.encode("utf-8"), f"coach-subject:{user_id}".encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{CODE_PREFIX}{digest[:_CODE_HEX_LEN]}"


def user_exists(pools: Pools, user_id: int) -> bool:
    with pools.write.connection() as conn:
        return conn.execute("SELECT 1 FROM app_user WHERE id = %s", (user_id,)).fetchone() is not None


def merged_keys(pools: Pools, user_id: int) -> tuple[str, ...]:
    """使用者全部（電腦, 帳號）的比對鍵（已小寫）。沒有任何對應時為空 tuple（結果必須是『什麼都沒有』，不得退化成全部）。"""
    with pools.write.connection() as conn:
        rows = dict_exec(conn, "SELECT hostname, os_user FROM user_machine WHERE user_id = %(u)s", {"u": user_id}).fetchall()
    return tuple(sorted({identity_key(r["hostname"], r["os_user"]) for r in rows}))


def merged_scope(pools: Pools, user_id: int) -> Scope:
    return Scope(keys=merged_keys(pools, user_id))


def merged_usage_summary(pools: Pools, user_id: int) -> dict:
    """該使用者合併後的資料概況（依來源）：session 數、user／assistant 訊息數、期間。
    供確認『跨機器資料已合併』以及後續分析批次的輸入範圍。只讀取，不寫入。"""
    scope = merged_scope(pools, user_id)
    keys = list(scope.keys or ())
    result = {"machines": len(keys), "sources": [], "sessions": 0, "userMessages": 0, "assistantMessages": 0, "firstTs": None, "lastTs": None}
    if not keys:
        return result
    with pools.read.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT s.source, count(DISTINCT s.session_id) AS sessions, "
            "       count(m.id) FILTER (WHERE m.role = 'user') AS user_msgs, "
            "       count(m.id) FILTER (WHERE m.role = 'assistant') AS asst_msgs, "
            "       min(s.first_ts) AS first_ts, max(s.last_ts) AS last_ts "
            "FROM public.session s LEFT JOIN public.message m ON m.session_id = s.session_id "
            f"WHERE {scope.sql('s')} GROUP BY s.source ORDER BY s.source",
            scope.params(),
        ).fetchall()
    for r in rows:
        result["sources"].append(
            {"source": r["source"], "sessions": r["sessions"], "userMessages": r["user_msgs"], "assistantMessages": r["asst_msgs"]}
        )
        result["sessions"] += r["sessions"]
        result["userMessages"] += r["user_msgs"]
        result["assistantMessages"] += r["asst_msgs"]
        for k, col in (("firstTs", "first_ts"), ("lastTs", "last_ts")):
            v = r[col]
            if v is not None and (result[k] is None or (v < result[k] if k == "firstTs" else v > result[k])):
                result[k] = v
    for k in ("firstTs", "lastTs"):
        if result[k] is not None:
            result[k] = result[k].isoformat()
    return result


def unmapped_identities(pools: Pools) -> list[dict]:
    """AgentMonitor 資料庫中出現過、但沒有任何 Web 使用者對應的（電腦, 帳號）。
    這些資料不納入個人評分（FR-006）。依 session 數由多到少。"""
    with pools.write.connection() as conn:
        mapped = {
            identity_key(r["hostname"], r["os_user"])
            for r in dict_exec(conn, "SELECT hostname, os_user FROM user_machine").fetchall()
        }
    with pools.read.connection() as conn:
        seen = dict_exec(
            conn,
            "SELECT hostname, os_user, count(*) AS sessions, "
            "       array_agg(DISTINCT source ORDER BY source) AS sources, max(last_ts) AS last_seen "
            "FROM public.session GROUP BY hostname, os_user ORDER BY count(*) DESC, hostname, os_user",
        ).fetchall()
    return [
        {
            "hostname": s["hostname"],
            "osUser": s["os_user"],
            "sessions": s["sessions"],
            "sources": s["sources"],
            "lastSeen": s["last_seen"].isoformat() if s["last_seen"] else None,
        }
        for s in seen
        if identity_key(s["hostname"], s["os_user"]) not in mapped
    ]
