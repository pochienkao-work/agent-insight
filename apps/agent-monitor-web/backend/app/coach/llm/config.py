"""LLM 設定（存 web.coach_setting 的 'llm'）。金鑰不入庫，只存環境變數名稱。"""
from __future__ import annotations

import copy
import json
import re
from dataclasses import dataclass

from ...db import Pools, dict_exec

PURPOSES = ("task_category", "behavior_confirm", "behavior_judge", "recommendation", "skill_draft", "collab_analysis")
TIERS = ("local", "cloud")

# 預設分層（step-001 Q10 建議，待使用者確認）：含對話片段的用途走 local；只含摘要的用途可走 cloud。
DEFAULT_PURPOSE_TIER = {
    "task_category": "local",
    "behavior_confirm": "local",
    "behavior_judge": "local",
    "recommendation": "cloud",
    "skill_draft": "cloud",
    # 協作總覽 AI 分析：輸入已去除姓名與帳號（只以 subjectCode 標識），不含對話片段，故不列入 SENSITIVE_PURPOSES；預設仍走 local。
    "collab_analysis": "local",
}
# 這些用途的輸入含對話片段，**不得**設為 cloud（即使 allow_cloud 開啟）
SENSITIVE_PURPOSES = ("task_category", "behavior_confirm", "behavior_judge")

_TIER_DEFAULT = {"base_url": "", "model": "", "api_key_env": "", "timeout_s": 60, "max_tokens": 700}
DEFAULT_CONFIG = {
    "enabled": False,
    "allow_cloud": False,
    "purposes": dict(DEFAULT_PURPOSE_TIER),
    "tiers": {"local": dict(_TIER_DEFAULT), "cloud": dict(_TIER_DEFAULT)},
}
_ENV_NAME = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")


@dataclass(frozen=True)
class LLMConfig:
    enabled: bool
    allow_cloud: bool
    purposes: dict
    tiers: dict

    def tier_for(self, purpose: str) -> str:
        return self.purposes.get(purpose, DEFAULT_PURPOSE_TIER.get(purpose, "local"))

    def usable_tier(self, purpose: str) -> tuple[str, dict] | None:
        """目前可用的（tier, 設定）；停用、雲端未允許、設定不完整時回 None。"""
        if not self.enabled:
            return None
        tier = self.tier_for(purpose)
        if tier == "cloud" and (not self.allow_cloud or purpose in SENSITIVE_PURPOSES):
            return None
        cfg = self.tiers.get(tier) or {}
        if not cfg.get("base_url") or not cfg.get("model"):
            return None
        return tier, cfg

    def public(self) -> dict:
        """給管理畫面的版本（本來就不含金鑰，只有環境變數名稱）。"""
        return {"enabled": self.enabled, "allowCloud": self.allow_cloud, "purposes": self.purposes, "tiers": self.tiers,
                "sensitivePurposes": list(SENSITIVE_PURPOSES)}


def _merge(stored: dict | None) -> dict:
    cfg = copy.deepcopy(DEFAULT_CONFIG)
    if not stored:
        return cfg
    cfg["enabled"] = bool(stored.get("enabled", False))
    cfg["allow_cloud"] = bool(stored.get("allow_cloud", False))
    cfg["purposes"].update({k: v for k, v in (stored.get("purposes") or {}).items() if k in PURPOSES and v in TIERS})
    for t in TIERS:
        cfg["tiers"][t].update({k: v for k, v in ((stored.get("tiers") or {}).get(t) or {}).items() if k in _TIER_DEFAULT})
    return cfg


def load_config(pools: Pools) -> LLMConfig:
    with pools.write.connection() as conn:
        row = dict_exec(conn, "SELECT value FROM coach_setting WHERE key = 'llm'").fetchone()
    c = _merge(row["value"] if row else None)
    return LLMConfig(c["enabled"], c["allow_cloud"], c["purposes"], c["tiers"])


def validate_config(raw: dict) -> dict:
    """驗證並正規化管理員送來的設定；不合法拋 ValueError（訊息為繁中）。"""
    c = _merge(raw)
    for p, t in c["purposes"].items():
        if p in SENSITIVE_PURPOSES and t == "cloud":
            raise ValueError(f"用途「{p}」的輸入含對話片段，不可設為雲端")
    for name, t in c["tiers"].items():
        url = str(t["base_url"]).strip()
        if url and not url.lower().startswith(("http://", "https://")):
            raise ValueError(f"{name} 的 base_url 必須是 http:// 或 https://")
        t["base_url"] = url.rstrip("/")
        t["model"] = str(t["model"]).strip()
        env = str(t["api_key_env"]).strip()
        if env and not _ENV_NAME.match(env):
            raise ValueError(f"{name} 的 api_key_env 必須是環境變數名稱（大寫英數與底線），不要直接填入金鑰")
        t["api_key_env"] = env
        for k, lo, hi in (("timeout_s", 1, 600), ("max_tokens", 16, 8000)):
            try:
                v = int(t[k])
            except (TypeError, ValueError):
                raise ValueError(f"{name} 的 {k} 必須是整數") from None
            if not lo <= v <= hi:
                raise ValueError(f"{name} 的 {k} 必須在 {lo} 到 {hi} 之間")
            t[k] = v
    if c["enabled"]:
        needed = {c["purposes"][p] for p in PURPOSES}
        for tier in needed:
            if tier == "cloud" and not c["allow_cloud"]:
                continue  # 雲端未允許：該用途會被視為不可用，不是設定錯誤
            if not c["tiers"][tier]["base_url"] or not c["tiers"][tier]["model"]:
                raise ValueError(f"啟用 LLM 時，{tier} 需要填寫 base_url 與 model")
    return c


def save_config(pools: Pools, raw: dict, updated_by: str) -> LLMConfig:
    c = validate_config(raw)
    with pools.write.connection() as conn:
        conn.execute(
            "INSERT INTO coach_setting (key, value, updated_by) VALUES ('llm', %s::jsonb, %s) "
            "ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now(), updated_by = excluded.updated_by",
            (json.dumps(c), updated_by),
        )
    return LLMConfig(c["enabled"], c["allow_cloud"], c["purposes"], c["tiers"])
