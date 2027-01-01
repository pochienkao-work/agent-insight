"""規則集版本管理（FR-102）：檢視、以既有版本為底新增版本、啟用。已存在版本的內容不可變（資料庫 trigger 強制）。"""
from __future__ import annotations

import copy
import json

from ..db import Pools, dict_exec
from . import feasibility
from .rules import MODES, checksum, default_behaviors, default_rules_payload


class RuleSetError(ValueError):
    pass


def detail(pools: Pools, rule_set_id: int) -> dict:
    with pools.write.connection() as conn:
        r = dict_exec(
            conn, "SELECT id, version, name, params, rules, is_active, created_by, created_at, checksum FROM coach_rule_set WHERE id = %s", (rule_set_id,)
        ).fetchone()
        used = conn.execute("SELECT count(*) FROM coach_run WHERE rule_set_id = %s", (rule_set_id,)).fetchone()[0]
    if r is None:
        raise LookupError("找不到規則集")
    specs = (r["rules"] or {}).get("behaviors") or {}
    behaviors = []
    for b in feasibility.BEHAVIORS:
        if b.key == "task_category":
            continue
        spec = specs.get(b.key)
        behaviors.append({
            "key": b.key, "label": b.label, "level": (spec or {}).get("level", b.level),
            "detectionMode": (spec or {}).get("detection_mode", "off"),
            "definition": (spec or {}).get("definition", ""),
            "rules": [{"key": x["key"], "kind": x["kind"], "confidence": x["confidence"], "llmConfirm": bool(x.get("llm_confirm")),
                       "pattern": x.get("pattern"), "names": x.get("names")} for x in (spec or {}).get("rules", [])],
        })
    return {"id": r["id"], "version": r["version"], "name": r["name"], "params": r["params"], "isActive": r["is_active"],
            "createdBy": r["created_by"], "createdAt": r["created_at"].isoformat(), "checksum": r["checksum"],
            "usedByRuns": used, "hasBehaviorRules": bool(specs), "behaviors": behaviors}


def create_version(pools: Pools, *, base_id: int | None, name: str, modes: dict[str, str], params_patch: dict, created_by: str) -> int:
    """以某版本（預設為啟用中的版本）為底，修改各行為的 detection_mode／參數，產生新版本（不啟用）。"""
    known = {b.key for b in feasibility.BEHAVIORS if b.key != "task_category"}
    for beh, mode in modes.items():
        if beh not in known:
            raise RuleSetError(f"未知的行為：{beh}")
        if mode not in MODES:
            raise RuleSetError(f"未知的偵測模式：{mode}（可用：{', '.join(MODES)}）")
    with pools.write.connection() as conn:
        base = dict_exec(
            conn,
            "SELECT params, rules FROM coach_rule_set WHERE (%(b)s::bigint IS NOT NULL AND id = %(b)s) OR (%(b)s::bigint IS NULL AND is_active) LIMIT 1",
            {"b": base_id},
        ).fetchone()
        if base is None:
            raise LookupError("找不到作為基礎的規則集")
        rules = copy.deepcopy(base["rules"]) if (base["rules"] or {}).get("behaviors") else default_rules_payload()
        defaults = default_behaviors()
        for beh, mode in modes.items():
            rules["behaviors"].setdefault(beh, defaults[beh])
            rules["behaviors"][beh]["detection_mode"] = mode
        params = {**base["params"], **params_patch}
        thr = params.get("coverage_threshold", 0.5)
        if not isinstance(thr, (int, float)) or isinstance(thr, bool) or not 0 <= thr <= 1:
            raise RuleSetError("coverage_threshold 必須介於 0 到 1")
        mt = params.get("min_tasks", 5)
        if not isinstance(mt, int) or isinstance(mt, bool) or mt < 1:
            raise RuleSetError("min_tasks 必須是正整數")
        version = conn.execute("SELECT coalesce(max(version), 0) + 1 FROM coach_rule_set").fetchone()[0]
        row = conn.execute(
            "INSERT INTO coach_rule_set (version, name, params, rules, is_active, created_by, checksum) "
            "VALUES (%s, %s, %s::jsonb, %s::jsonb, false, %s, %s) RETURNING id",
            (version, name.strip() or f"v{version}", json.dumps(params), json.dumps(rules, ensure_ascii=False), created_by, checksum(params, rules)),
        ).fetchone()
        return row[0]


def activate(pools: Pools, rule_set_id: int) -> None:
    with pools.write.connection() as conn:
        if conn.execute("SELECT 1 FROM coach_rule_set WHERE id = %s", (rule_set_id,)).fetchone() is None:
            raise LookupError("找不到規則集")
        conn.execute("UPDATE coach_rule_set SET is_active = false WHERE is_active AND id <> %s", (rule_set_id,))
        conn.execute("UPDATE coach_rule_set SET is_active = true WHERE id = %s", (rule_set_id,))
