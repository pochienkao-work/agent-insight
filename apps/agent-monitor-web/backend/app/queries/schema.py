"""AgentMonitor（public）資料表的能力偵測：資料庫尚未升級到 migration 008／009，或尚未授權時，Web 仍可使用。"""
from __future__ import annotations

from dataclasses import dataclass

from ..db import dict_exec


@dataclass(frozen=True)
class Features:
    #: session 有子 Agent 欄位（migration 008）
    subagent: bool
    #: 有模型單價對應表且可讀取（migration 009）
    alias: bool
    #: tool_call 有指令／參數欄位且可讀取保存期限（migration 009）
    detail: bool


_SQL = """
SELECT
  EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.session') AND attname = 'is_subagent' AND NOT attisdropped) AS subagent,
  coalesce(has_table_privilege(to_regclass('public.model_alias'), 'SELECT'), false) AS alias,
  EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.tool_call') AND attname = 'input_text' AND NOT attisdropped)
    AND coalesce(has_table_privilege(to_regclass('public.retention_setting'), 'SELECT'), false) AS detail
"""


def features(conn) -> Features:
    r = dict_exec(conn, _SQL).fetchone()
    return Features(subagent=bool(r["subagent"]), alias=bool(r["alias"]), detail=bool(r["detail"]))
