"""資料可行性定義（FR-001、FR-002）：行為清單、每個行為在 session 層級的可觀測條件、各來源的可偵測性與建議偵測層級。

內容來自 .runtime/dev-pilot/agent-coach-20261102/feasibility-matrix.md（step-001 產出，v2 以開發 DB 實測校正）。
可偵測性是『資料有沒有那種欄位』的判斷（靜態）；coverage 是『這位使用者實際有多少 session 具備所需欄位』（動態，逐批次計算）。
兩者分開：靜態矩陣說明限制，coverage 才用來決定要不要給分。

來源代碼沿用 DB 的 source 欄位：claude-code、codex、gemini（Gemini CLI）、antigravity、copilot。
antigravity 自 AgentMonitor migration 008 起獨立；model／token 欄位語意未驗證。
"""
from __future__ import annotations

from dataclasses import dataclass

# session 層級旗標（皆由 DB 欄位確定性計算，見 analysis.py）
FLAGS = ("f_user", "f_multi", "f_asst", "f_tool", "f_file", "f_model", "f_usage", "f_skill", "f_test")

YES, PARTIAL, NO = "yes", "partial", "no"
SOURCES = ("claude-code", "codex", "gemini", "antigravity", "copilot")


@dataclass(frozen=True)
class Behavior:
    key: str
    label: str
    #: 該行為在某個 session 可被觀測所需的旗標（全部為真才算可觀測）
    requires: tuple[str, ...]
    #: 建議偵測層級（A＝rule、B＝rule_then_llm、C＝llm、off）；step-004 的 detection_mode 初值
    level: str
    #: 各來源可偵測性（靜態判斷）：claude-code、codex、gemini、antigravity、copilot
    detectability: tuple[str, str, str, str, str]
    #: 提示（顯示於可行性矩陣畫面）
    note: str = ""

    def source_detectability(self) -> dict[str, str]:
        return dict(zip(SOURCES, self.detectability))


BEHAVIORS: tuple[Behavior, ...] = (
    Behavior("skill_invocation", "Skill 呼叫", ("f_tool",), "A", (YES, YES, YES, YES, NO), "非 Claude 為讀取 SKILL.md 的推估"),
    Behavior("tool_utilization", "工具使用", ("f_tool",), "A", (YES, YES, YES, YES, NO)),
    Behavior("delegation", "委派（subagent）", ("f_tool",), "A", (YES, YES, NO, NO, NO), "sidechain／Task 類工具"),
    Behavior("human_in_the_loop", "人工介入（詢問使用者）", ("f_tool",), "A", (YES, NO, PARTIAL, PARTIAL, NO), "作為 Agent Collaboration 指標，不獨立成維度"),
    Behavior("agent_model_selection", "Agent／模型選擇", ("f_model",), "A", (YES, YES, NO, YES, NO), "Gemini CLI 無 model 欄位；Antigravity 取自對話資料庫（未驗證）"),
    Behavior("task_planning", "任務規劃", ("f_user", "f_asst"), "B", (PARTIAL, PARTIAL, PARTIAL, PARTIAL, NO)),
    Behavior("decomposition", "任務拆解", ("f_user", "f_asst"), "B", (PARTIAL, PARTIAL, PARTIAL, PARTIAL, NO)),
    Behavior("result_verification", "結果驗證", ("f_user", "f_asst", "f_tool"), "B", (PARTIAL, PARTIAL, PARTIAL, PARTIAL, NO), "無法判定測試是否通過；信心上限 0.6"),
    Behavior("requirement_refinement", "需求修正", ("f_user", "f_multi"), "B", (YES, PARTIAL, PARTIAL, PARTIAL, NO), "需 ≥2 個 user 輪"),
    Behavior("review", "審查", ("f_user", "f_asst"), "B", (PARTIAL, NO, NO, NO, NO)),
    Behavior("rework", "返工", ("f_user", "f_asst"), "B", (PARTIAL, NO, PARTIAL, PARTIAL, NO), "只有 Claude 有 file_path 可用"),
    Behavior("completion", "任務完成", ("f_user", "f_asst"), "B", (PARTIAL, PARTIAL, PARTIAL, PARTIAL, NO), "沒有明確完成事件，信心低"),
    Behavior("problem_definition", "問題定義", ("f_user",), "C", (YES, PARTIAL, PARTIAL, PARTIAL, NO)),
    Behavior("context_building", "背景建立", ("f_user",), "C", (YES, PARTIAL, PARTIAL, PARTIAL, NO)),
    Behavior("critical_thinking", "批判檢視", ("f_user",), "C", (YES, NO, PARTIAL, PARTIAL, NO)),
    Behavior("decision_making", "決策", ("f_user",), "C", (YES, PARTIAL, PARTIAL, PARTIAL, NO)),
    Behavior("task_category", "任務分類", ("f_user",), "C", (YES, YES, YES, YES, NO), "FR-106；規則粗分＋LLM"),
)

COMPLETENESS, CAPABILITY = "completeness", "capability"


@dataclass(frozen=True)
class DataCategory:
    """資料類別（用量、回應文字…）：與『行為』分開，說明某個來源有沒有採集到這一類原始資料。"""
    key: str
    label: str
    requires: tuple[str, ...]
    #: completeness＝每個 session 理應都有；capability＝視使用情境才出現（低比例不代表缺漏，不得據此扣分）
    kind: str
    #: 各來源可偵測性（靜態判斷，反映目前採集程式的實際能力）：claude-code、codex、gemini、antigravity、copilot
    detectability: tuple[str, str, str, str, str]
    note: str = ""

    def source_detectability(self) -> dict[str, str]:
        return dict(zip(SOURCES, self.detectability))


DATA_CATEGORIES: tuple[DataCategory, ...] = (
    DataCategory("usage", "用量（Token）", ("f_usage",), COMPLETENESS, (YES, YES, NO, PARTIAL, NO),
                 "Gemini CLI 的紀錄沒有 model 與 token；Antigravity 取自對話資料庫、欄位語意未驗證；Copilot 本機資料為空"),
    DataCategory("response_text", "回應文字", ("f_asst",), COMPLETENESS, (YES, YES, PARTIAL, YES, NO),
                 "Gemini CLI 本機只有使用者訊息；Antigravity 有回應"),
    DataCategory("tool_call", "Tool Call", ("f_tool",), CAPABILITY, (YES, YES, YES, YES, NO), "行為分析只使用工具名稱與分類；指令內容不作為分析輸入，不保存執行結果"),
    DataCategory("file_path", "檔案路徑", ("f_file",), CAPABILITY, (YES, PARTIAL, PARTIAL, PARTIAL, NO),
                 "Codex 取自 apply_patch 第一個檔案（已用本機 1267 筆實際呼叫驗證格式；一個 patch 改多檔只記第一個）；Antigravity 取自 TargetFile"),
    DataCategory("skill", "Skill 呼叫", ("f_skill",), CAPABILITY, (YES, PARTIAL, PARTIAL, PARTIAL, NO), "非 Claude 為讀取 SKILL.md 的推估"),
    DataCategory("test_event", "測試／建置事件", ("f_test",), CAPABILITY, (YES, YES, PARTIAL, PARTIAL, NO),
                 "由指令關鍵字分類（測試、型別檢查／lint、建置），分析只使用分類、不使用指令文字，不保存結果，無法判定是否通過；"
                 "需要 AgentMonitor 資料庫升級到 migration 007，舊資料需重新匯入才有分類"),
)
DATA_CATEGORY_KEYS = tuple(c.key for c in DATA_CATEGORIES)
_DATA_BY_KEY = {c.key: c for c in DATA_CATEGORIES}


def data_category(key: str) -> DataCategory:
    return _DATA_BY_KEY[key]


BEHAVIOR_KEYS = tuple(b.key for b in BEHAVIORS)
_BY_KEY = {b.key: b for b in BEHAVIORS}


def behavior(key: str) -> Behavior:
    return _BY_KEY[key]


def observable(flags: dict[str, bool], requires: tuple[str, ...]) -> bool:
    return all(flags.get(f, False) for f in requires)
