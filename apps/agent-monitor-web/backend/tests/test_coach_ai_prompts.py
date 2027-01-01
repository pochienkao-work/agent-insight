"""協作總覽 AI 分析（collab_analysis）的 purpose、單張卡片提示與輸出驗證（純單元測試，不需資料庫）。"""
from __future__ import annotations

import copy

import pytest

from app.coach.llm import LLMConfig, validate_config
from app.coach.llm.config import DEFAULT_CONFIG, SENSITIVE_PURPOSES
from app.coach.llm.prompts import (
    COLLAB_CARD_LABELS, COLLAB_CARD_NAMES, COLLAB_CARDS, COLLAB_POINT_MAX_CHARS, PROMPT_VERSIONS, system_collab_card, validate_collab_card,
)


def _out(n: int = 3) -> dict:
    return {"points": [f"觀察到第 {i} 點，數值 0.{i}" for i in range(n)]}


def _cfg(*, enabled=True, allow_cloud=False, tier="local") -> LLMConfig:
    c = copy.deepcopy(DEFAULT_CONFIG)
    for t in ("local", "cloud"):
        c["tiers"][t].update(base_url="http://x", model="m")
    c["purposes"]["collab_analysis"] = tier
    return LLMConfig(enabled, allow_cloud, c["purposes"], c["tiers"])


def test_purpose_defaults_to_local_and_is_not_sensitive():
    assert DEFAULT_CONFIG["purposes"]["collab_analysis"] == "local"
    assert "collab_analysis" not in SENSITIVE_PURPOSES
    assert PROMPT_VERSIONS["collab_analysis"] == "collab_analysis@v4"


def test_each_card_has_its_own_prompt_that_names_only_that_card_and_requires_independence():
    for key in COLLAB_CARDS:
        s = system_collab_card(key)
        assert COLLAB_CARD_LABELS[key] in s and "只針對這張卡片" in s and "不得提及、比較或推論其他卡片" in s
        assert "合法 JSON" in s and '{"points"' in s                      # 格式化後的大括號正確
        for other, names in COLLAB_CARD_NAMES.items():
            if other != key:
                assert not any(n in COLLAB_CARD_LABELS[key] for n in names), (key, other)   # 卡片說明文字不夾帶他卡名稱


def test_validate_config_accepts_cloud_for_collab_analysis_but_usable_tier_needs_allow_cloud():
    v = validate_config({"enabled": True, "allow_cloud": False, "purposes": {"collab_analysis": "cloud"}, "tiers": {"local": {"base_url": "http://a", "model": "m"}}})
    assert v["purposes"]["collab_analysis"] == "cloud"
    assert _cfg(tier="cloud", allow_cloud=False).usable_tier("collab_analysis") is None
    assert _cfg(tier="cloud", allow_cloud=True).usable_tier("collab_analysis")[0] == "cloud"
    assert _cfg(tier="local").usable_tier("collab_analysis")[0] == "local"
    assert _cfg(enabled=False).usable_tier("collab_analysis") is None


@pytest.mark.parametrize("n", [3, 4, 5])
def test_validator_accepts_three_to_five_points(n):
    assert len(validate_collab_card("thinking")(_out(n))["points"]) == n


@pytest.mark.parametrize("bad", [
    {"points": ["只有一點"]},            # 點數不足
    {"points": ["a"] * 6},               # 點數過多
    {"points": ["a", "  ", "c"]},        # 空字串
    {"points": "不是陣列"},
    {},                                   # 缺 points
])
def test_validator_rejects_malformed_output(bad):
    with pytest.raises((ValueError, KeyError, TypeError)):
        validate_collab_card("working")(bad)


def test_validator_rejects_a_card_that_mentions_another_card():
    o = {"points": ["觀察到驗證比率偏低；對照 Thinking Pattern 的結果可知…", "b", "c"]}
    with pytest.raises(ValueError, match="卡片獨立性"):
        validate_collab_card("working")(o)
    # 提到自己的名稱沒問題
    validate_collab_card("thinking")({"points": ["觀察到 Thinking Pattern 的規劃比率為 0.4", "b", "c"]})


def test_insufficient_card_may_have_fewer_points():
    one = {"points": ["資料不足：尚無月度快照，需累積至少兩個月。"]}
    with pytest.raises(ValueError):
        validate_collab_card("behavior_evolution")(one)
    assert len(validate_collab_card("behavior_evolution", insufficient=True)(one)["points"]) == 1


def test_overlong_points_are_truncated_not_rejected():
    o = {"points": ["長" * 500, "b", "c"]}                   # 模型常寫得比提示要求的更長
    out = validate_collab_card("agent_collaboration")(o)
    assert len(out["points"][0]) == COLLAB_POINT_MAX_CHARS and out["points"][0].endswith("…")
    assert out["points"][1:] == ["b", "c"]
