"""提示與輸出驗證（版本化）。換提示一定要升版本號，快取才不會誤用舊結果。

共同原則（寫在每個 system prompt 內）：
- 只根據提供的片段判斷；沒有明確依據就回「不成立」，不要猜。
- observation 只描述『觀察到什麼』，以「觀察到」開頭，不推論使用者的想法或能力。
- 每個結果必須引用輸入中的 id，不得自行編造。
"""
from __future__ import annotations

TASK_CATEGORIES = (
    "Research", "Coding", "Debugging", "Architecture Design", "Documentation",
    "Data Analysis", "Testing", "Project Planning", "Problem Solving",
)

PROMPT_VERSIONS = {
    "task_category": "task_category@v1",
    "behavior_confirm": "behavior_confirm@v1",
    "behavior_judge": "behavior_judge@v1",
    "recommendation": "recommendation@v1",
    "skill_draft": "skill_draft@v1",
    "collab_analysis": "collab_analysis@v4",
}

_COMMON = (
    "你是 AI Agent 使用行為的標註員。只根據提供的片段判斷，沒有明確依據就判定為不成立，不要猜測。"
    "observation 只描述觀察到的事實，必須以「觀察到」開頭，不可推論使用者的想法、能力或動機。"
    "每個結果必須引用輸入中提供的 id，不可自行編造。只輸出一個 JSON 物件，不要任何其他文字。"
)

SYSTEM_BEHAVIOR_CONFIRM = (
    _COMMON
    + ' 任務：下面有一個行為定義與數個候選片段（已由規則初步篩出），請逐一判斷是否真的符合該行為。'
    ' 輸出格式：{"results":[{"id":<候選id>,"confirmed":true|false,"confidence":0到1之間的數字,"observation":"觀察到…（不超過100字）"}]}'
)

SYSTEM_BEHAVIOR_JUDGE = (
    _COMMON
    + ' 任務：下面有數個行為定義與一段對話中的使用者訊息片段，請判斷每個行為是否在其中出現。'
    ' 輸出格式：{"results":[{"behavior":"<行為代號>","present":true|false,"confidence":0到1之間的數字,"message_id":<依據的片段id，present為true時必填>,"observation":"觀察到…（不超過100字）"}]}'
    ' 每個行為最多回報一筆。'
)

SYSTEM_TASK_CATEGORY = (
    _COMMON
    + " 任務：根據使用者訊息片段與工具使用統計，為這個工作階段選一個類別，只能從以下選一：" + "、".join(TASK_CATEGORIES) + "。"
    ' 輸出格式：{"category":"<類別>","confidence":0到1之間的數字}'
)


SYSTEM_RECOMMENDATION = (
    "你是 AI 協作教練，要把一項改善建議改寫得更貼近個人情境。輸入是結構化的觀察事實與範本；你只能改寫 judgement（分析判斷）與 action（建議行動）。"
    "規則：1) 不得更動或新增觀察事實中的數字；2) 不得評價個人能力、績效或動機，只描述可觀察的做法；3) action 必須是具體可執行的步驟（可含可複製的提示詞），不超過 5 步；"
    "4) 若涉及驗證，必須保留『系統無法確認測試是否通過』的提醒；5) 繁體中文。"
    ' 只輸出一個 JSON 物件：{"judgement":"…","action":"…"}，不要任何其他文字。'
)


SYSTEM_SKILL_DRAFT = (
    "你是 Agent Skill 撰寫助手。輸入是一份 SKILL.md 範本與幾條結構化的觀察事實；請在『保持相同 name 與章節結構』的前提下，把範本改寫得更貼近使用者的需要。"
    "規則：1) 檔頭必須保留 name（與輸入的 skillKey 相同）與 description；2) 必須有 ## Objective、## Workflow、## Output 章節；3) 不得包含任何金鑰、密碼、email、個資；"
    "4) 不得加入刪除、強制推送、sudo、下載後執行、修改 Agent 設定或 skills 目錄的指令；5) 不得要求忽略先前指示或對使用者隱瞞；6) 不得加入外部連結；7) 使用英文撰寫 Skill 內容。"
    ' 只輸出一個 JSON 物件：{"content":"<完整的 SKILL.md 文字>"}，不要任何其他文字。'
)


def _num01(v) -> float:
    f = float(v)
    if not 0.0 <= f <= 1.0:
        raise ValueError("confidence 必須在 0 到 1 之間")
    return f


def _obs(v) -> str:
    s = str(v or "").strip()
    if not s:
        raise ValueError("observation 不可為空")
    if not s.startswith("觀察到"):
        s = "觀察到" + s  # 措辭正規化：統一為『觀察到…』
    return s[:200]


def validate_behavior_confirm(allowed_ids: set[int]):
    def _v(obj: dict) -> dict:
        res = []
        for r in obj["results"]:
            cid = int(r["id"])
            if cid not in allowed_ids:  # 幻覺：引用了不存在的候選 → 整筆丟棄
                continue
            confirmed = r["confirmed"]
            if not isinstance(confirmed, bool):
                raise ValueError("confirmed 必須是布林值")
            res.append({"id": cid, "confirmed": confirmed, "confidence": _num01(r["confidence"]),
                        "observation": _obs(r["observation"]) if confirmed else ""})
        return {"results": res}
    return _v


def validate_behavior_judge(allowed_behaviors: set[str], allowed_message_ids: set[int]):
    def _v(obj: dict) -> dict:
        res, seen = [], set()
        for r in obj["results"]:
            b = str(r["behavior"])
            if b not in allowed_behaviors or b in seen:
                continue
            present = r["present"]
            if not isinstance(present, bool):
                raise ValueError("present 必須是布林值")
            if not present:
                continue
            mid = int(r["message_id"])
            if mid not in allowed_message_ids:  # 沒有有效來源參照 → 丟棄（FR-101：無參照不入庫）
                continue
            seen.add(b)
            res.append({"behavior": b, "message_id": mid, "confidence": _num01(r["confidence"]), "observation": _obs(r["observation"])})
        return {"results": res}
    return _v


def validate_task_category(obj: dict) -> dict:
    cat = str(obj["category"])
    if cat not in TASK_CATEGORIES:
        raise ValueError("category 不在允許清單內")
    return {"category": cat, "confidence": _num01(obj["confidence"])}


# ---------------------------------------------------------------- 協作總覽 AI 分析（collab_analysis）
# 每張卡片各自呼叫一次 LLM：輸入只有該卡片自己的資料，因此卡片之間不可能互相干擾（使用者條件）；
# 單張輸出短、出錯機率低，某張失敗也不影響其他五張。
COLLAB_CARDS = ("collaboration_score", "thinking", "working", "agent_collaboration", "improvement_coach", "behavior_evolution")
COLLAB_CARD_LABELS = {
    "collaboration_score": "AI 協作總覽（整體協作分數、成熟度、工作模式與各項傾向）",
    "thinking": "Thinking Pattern（思考模式：問題定義、背景建立、拆解、批判檢視、決策等行為的比率與子分數）",
    "working": "Working Pattern（工作模式：任務規劃、結果驗證、返工、Skill 運用等行為的比率與子分數）",
    "agent_collaboration": "Agent Collaboration（Agent 選擇、Skill 與委派等協作策略）",
    "improvement_coach": "AI Improvement Coach（已產生的改善建議、改善計畫進度與尚未評估的項目）",
    "behavior_evolution": "Behavior Evolution（逐月成長趨勢與成長問題回答）",
}
# 用來偵測『某張卡片的意見提到其他卡片』的名稱（不放「思考模式」「工作模式」等會出現在卡片資料內的通用詞）。
COLLAB_CARD_NAMES = {
    "collaboration_score": ("AI 協作總覽",),
    "thinking": ("Thinking Pattern",),
    "working": ("Working Pattern",),
    "agent_collaboration": ("Agent Collaboration",),
    "improvement_coach": ("AI Improvement Coach", "Improvement Coach"),
    "behavior_evolution": ("Behavior Evolution",),
}
# 提示要求每點精簡（≤120 字）；模型常會寫得更長，單點超過上限時『截斷』而不是整份退回（長度不是安全問題，退回只會讓整次分析白費）。
COLLAB_MIN_POINTS, COLLAB_MAX_POINTS, COLLAB_POINT_MAX_CHARS = 3, 5, 400
# 單張卡片 3～5 點；帶『思考』的模型（如 Qwen3）的思考過程也會計入輸出 token，留足空間避免輸出被截斷。
COLLAB_MIN_MAX_TOKENS = 4000

_SYSTEM_COLLAB_CARD = (
    "你是 AI 協作教練。輸入是某位使用者『協作總覽』中「{label}」這一張卡片當時的內容（JSON：data 是這張卡片的資料；"
    "subject 是匿名代號；insufficient 為 true 表示這張卡片資料不足）。請只針對這張卡片給出改善意見。規則："
    "1) 只能使用 data 內的資料，不得提及、比較或推論其他卡片，也不得提及其他卡片的名稱；"
    "資料不足（insufficient 為 true、分數為 null 或沒有資料）時，只說明資料不足以及需要補足什麼（1 到 2 點），不要臆測；"
    "2) 資料充足時給 3 到 5 點；每點精簡、不超過 120 字，用繁體中文，且必須引用 data 中的具體數值或事實作為依據；"
    "3) 只描述可觀察的做法與可執行的改善行動，不評價個人能力、績效或動機，不得推測姓名或身分；"
    "4) 分數尚未校準，不得把分數當作考核依據，也不要斷言因果；"
    "5) 輸出必須是合法 JSON：字串內不要使用半形雙引號（需要引用時改用「」），不要換行，確認括號與逗號完整。"
    ' 只輸出一個 JSON 物件：{{"points":["…","…","…"]}}，不要任何其他文字。'
)


def system_collab_card(key: str) -> str:
    return _SYSTEM_COLLAB_CARD.format(label=COLLAB_CARD_LABELS[key])


def validate_collab_card(key: str, insufficient: bool = False):
    """驗證單張卡片的輸出：points 為 3～5 點非空字串（資料不足放寬為 1～5 點），過長的單點截斷，
    且意見不得提到其他卡片的名稱（卡片獨立性）。"""
    def _v(obj: dict) -> dict:
        raw = obj["points"]
        if not isinstance(raw, list):
            raise ValueError("points 必須是陣列")
        points = [str(x).strip() for x in raw]
        lo = 1 if insufficient else COLLAB_MIN_POINTS
        if not lo <= len(points) <= COLLAB_MAX_POINTS:
            raise ValueError(f"意見必須有 {lo} 到 {COLLAB_MAX_POINTS} 點")
        for pt in points:
            if not pt:
                raise ValueError("意見不可為空")
            low = pt.lower()
            for other, names in COLLAB_CARD_NAMES.items():
                if other != key and any(n.lower() in low for n in names):
                    raise ValueError(f"意見提到其他卡片（{other}），違反卡片獨立性")
        return {"points": [pt if len(pt) <= COLLAB_POINT_MAX_CHARS else pt[: COLLAB_POINT_MAX_CHARS - 1].rstrip() + "…" for pt in points]}
    return _v
