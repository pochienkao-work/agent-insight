"""證據信心值口徑（FR-104）。

原則
- 信心值衡量『這筆觀察有多可信』，不是『使用者做得多好』。
- 事實類（欄位本身：Skill 呼叫、模型、工具名稱）信心高；文字推論類信心低；LLM 結果不得高於規則上限的混合值。
- Verification 類有硬上限 0.6：資料沒有指令內容與執行結果，**無法判定測試是否通過**（step-001 §3）。
- LLM 不可用而退回規則的 B／C 層結果，信心上限 0.4（只是粗略訊號）。
"""
from __future__ import annotations

FACT_TYPES = frozenset({"tool_call", "skill", "message_meta", "session_pattern"})
TEXT_TYPES = frozenset({"user_text", "assistant_text"})

#: 各行為信心值硬上限（未列者用 DEFAULT_CAP）
BEHAVIOR_CAPS = {
    "result_verification": 0.6,   # 無法判定是否通過
    "completion": 0.5,            # 沒有明確完成事件
    "rework": 0.7,
}
DEFAULT_CAP = 0.9
LLM_CAP = 0.75                    # LLM 判讀（含與規則混合）的上限
FALLBACK_CAP = 0.4                # LLM 不可用、退回規則的文字類結果上限
FALLBACK_FACTOR = 0.7


def cap_for(behavior: str) -> float:
    return BEHAVIOR_CAPS.get(behavior, DEFAULT_CAP)


def combine(
    *, detector: str, evidence_type: str, rule_conf: float | None, llm_conf: float | None, behavior: str, fallback: bool = False
) -> float:
    """detector：rule｜rule+llm｜llm。fallback：本應由 LLM 處理但退回規則。"""
    cap = cap_for(behavior)
    if detector == "rule":
        base = rule_conf if rule_conf is not None else 0.0
        if fallback and evidence_type in TEXT_TYPES:
            base = min(base * FALLBACK_FACTOR, FALLBACK_CAP)
        v = min(base, cap)
    elif detector == "rule+llm":
        v = min(0.5 * (rule_conf or 0.0) + 0.5 * (llm_conf or 0.0), LLM_CAP, cap)
    elif detector == "llm":
        v = min(0.8 * (llm_conf or 0.0), LLM_CAP, cap)
    else:
        raise ValueError(f"未知的 detector：{detector}")
    return round(max(0.0, min(1.0, v)), 3)
