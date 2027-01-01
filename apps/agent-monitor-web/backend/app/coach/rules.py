"""規則集與規則引擎（FR-102）。

規則集（web.coach_rule_set.rules）是資料，不是程式：每個行為有 detection_mode 與一組規則。
引擎只負責『套規則找出候選證據』，是否送 LLM 確認由 evidence.py 依 detection_mode 決定。

detection_mode（D22 分層混合）
  rule           A 層：欄位即事實，只用規則（規則證據直接入庫）
  rule_then_llm  B 層：規則篩候選，LLM 確認；LLM 不可用時保留規則結果（信心上限 0.4，計入 coverage 缺口）
  llm            C 層：LLM 為主；規則僅作 LLM 不可用時的粗略後備
  off            不偵測

規則種類（kind）
  text            對訊息文字比對正則（role: user｜assistant；position: any｜last）
  multi_turn_text 同 text，但只看第 2 個（含）以後的 user 輪（需求修正）
  tool            工具名稱（names 精確比對、不分大小寫；可 requires_rules 要求其他規則先命中）
  tool_skill      工具呼叫帶有 skill_name，且名稱符合 skill_pattern（測試／審查類 Skill）
  skill           Skill 呼叫／歸屬／斜線指令（事實）
  sidechain       sidechain（subagent）訊息
  model           使用的模型與切換
  repeat_file     同 session 對同一 file_path 重複變更（返工跡象，僅有 file_path 的來源）
  tool_summary    工具使用概況（session 層級事實）

每個規則可有：confidence（規則本身可信度）、observation（以「觀察到」開頭的模板）、max_per_session（避免洗版）、llm_confirm（B 層才送 LLM）。
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field

from ..db import Pools, dict_exec
from . import feasibility

MODES = ("rule", "rule_then_llm", "llm", "off")
LEVEL_MODE = {"A": "rule", "B": "rule_then_llm", "C": "llm", "off": "off"}

SHELL_TOOLS = ["Bash", "PowerShell", "run_command", "exec", "shell_command", "exec_command", "shell"]
PLAN_TOOLS = ["update_plan", "TodoWrite", "ExitPlanMode", "EnterPlanMode", "manage_task", "todo_write"]
ASK_TOOLS = ["AskUserQuestion", "ask_question", "ask_permission", "request_user_input"]
DELEGATE_TOOLS = ["Task", "Agent", "spawn_agent", "delegate"]

_VERIFY_USER = r"(跑.{0,3}測試|執行.{0,3}測試|請.{0,3}測試|測試看看|驗證|pytest|vitest|jest|npm test|pnpm test|\bbuild\b|\blint\b|typecheck|型別檢查|檢查結果|確認.{0,6}(正常|通過|可以))"
_VERIFY_ASST = r"(測試.{0,6}(通過|成功|失敗)|tests? (passed|failed)|build (succeeded|failed)|驗證.{0,4}(通過|完成)|passed|\d+ passed)"


def _t(key, role, pattern, conf, obs, *, evidence_type=None, llm_confirm=True, max_per_session=3, kind="text", position="any"):
    return {"key": key, "kind": kind, "role": role, "pattern": pattern, "confidence": conf, "observation": obs,
            "evidence_type": evidence_type or ("user_text" if role == "user" else "assistant_text"),
            "llm_confirm": llm_confirm, "max_per_session": max_per_session, "position": position}


def _tool(key, names, conf, obs, *, max_per_session=1, requires_rules=None):
    r = {"key": key, "kind": "tool", "names": names, "confidence": conf, "observation": obs, "evidence_type": "tool_call",
         "llm_confirm": False, "max_per_session": max_per_session}
    if requires_rules:
        r["requires_rules"] = requires_rules
    return r


def default_behaviors() -> dict:
    """預設行為規則（規則集 v2 的內容）。偵測層級初值取自 feasibility.BEHAVIORS（step-001 矩陣）。"""
    rules: dict[str, list[dict]] = {
        "skill_invocation": [{"key": "skill.fact", "kind": "skill", "confidence": 0.9, "observation": "", "evidence_type": "skill", "llm_confirm": False, "max_per_session": 5}],
        "tool_utilization": [{"key": "tool.summary", "kind": "tool_summary", "confidence": 0.9, "observation": "", "evidence_type": "session_pattern", "llm_confirm": False, "max_per_session": 1}],
        "delegation": [
            {"key": "deleg.sidechain", "kind": "sidechain", "confidence": 0.9, "observation": "觀察到委派 subagent（sidechain 回應 {n} 則）", "evidence_type": "message_meta", "llm_confirm": False, "max_per_session": 1},
            _tool("deleg.tool", DELEGATE_TOOLS, 0.8, "觀察到呼叫委派類工具「{name}」", max_per_session=2),
        ],
        "human_in_the_loop": [_tool("hitl.tool", ASK_TOOLS, 0.9, "觀察到向使用者提問或請求授權（工具「{name}」）", max_per_session=3)],
        "agent_model_selection": [{"key": "model.fact", "kind": "model", "confidence": 0.9, "observation": "", "evidence_type": "message_meta", "llm_confirm": False, "max_per_session": 3}],
        "task_planning": [
            # 不使用單獨的英文單字 plan：PoC 以真實資料發現 51% 的命中只因它（plan.md、/dev-pilot plan 等檔名與指令），幾乎都是誤判
            _t("plan.user", "user", r"(先.{0,6}(規劃|列出|擬定|做個?計畫)|計畫|規劃一下|步驟|roadmap|(write|make|create|draft)( a| an| the)? plan|plan (first|before)|待辦|TODO)", 0.5, "觀察到使用者要求或提供計畫／步驟"),
            _t("plan.assistant", "assistant", r"(以下是.{0,6}(計畫|步驟)|執行計畫|實作計畫|\bplan\b[:：]|步驟[一二三1-3][:：、.])", 0.35, "觀察到回應中提出計畫或步驟"),
            _tool("plan.tool", PLAN_TOOLS, 0.8, "觀察到使用規劃類工具「{name}」", max_per_session=2),
        ],
        "decomposition": [
            _t("decomp.user", "user", r"(拆解|拆分|子任務|分階段|分成.{0,4}(步|階段|部分)|breakdown|subtask)", 0.5, "觀察到使用者要求拆解任務"),
            _t("decomp.assistant", "assistant", r"(拆解成|拆成|子任務|分成.{0,4}(步|階段|部分)|subtasks?)", 0.35, "觀察到回應中將任務拆解"),
            _tool("decomp.tool", ["TodoWrite", "update_plan", "manage_task", "todo_write"], 0.5, "觀察到使用任務清單類工具「{name}」", max_per_session=1),
        ],
        "result_verification": [
            _t("verif.user_request", "user", _VERIFY_USER, 0.5, "觀察到使用者要求測試或驗證"),
            _t("verif.assistant_report", "assistant", _VERIFY_ASST, 0.35, "觀察到回應中回報測試或驗證結果（無法確認是否屬實）"),
            _tool("verif.exec_tool", SHELL_TOOLS, 0.3, "觀察到執行了指令類工具「{name}」（指令內容未採集，無法判定是否為驗證或是否通過）",
                  requires_rules=["verif.user_request", "verif.assistant_report"]),
            {"key": "verif.skill", "kind": "tool_skill", "skill_pattern": r"(test|qa|review|verify)", "confidence": 0.6,
             "observation": "觀察到呼叫測試／審查類 Skill「{skill}」", "evidence_type": "skill", "llm_confirm": False, "max_per_session": 2},
        ],
        "requirement_refinement": [
            _t("refine.user", "user", r"(改成|改為|不是.{0,8}而是|應該要|請修改|調整一下|補充|還要|另外|再加|不要.{0,6}要)", 0.5, "觀察到使用者修正或補充先前的要求", kind="multi_turn_text", max_per_session=3)
        ],
        "review": [
            _t("review.user", "user", r"(code ?review|審查|檢視.{0,6}(程式|程式碼)|幫我看看.{0,8}(問題|錯誤))", 0.5, "觀察到使用者要求審查"),
            {"key": "review.skill", "kind": "tool_skill", "skill_pattern": r"(review|審查)", "confidence": 0.7,
             "observation": "觀察到呼叫審查類 Skill「{skill}」", "evidence_type": "skill", "llm_confirm": False, "max_per_session": 2},
        ],
        "rework": [
            {"key": "rework.repeat_file", "kind": "repeat_file", "min_count": 3, "confidence": 0.5,
             "observation": "觀察到同一檔案在本次任務中被變更 {count} 次", "evidence_type": "tool_call", "llm_confirm": False, "max_per_session": 3},
            _t("rework.user", "user", r"(重做|重新來|還是不行|又錯了|沒有效|revert|回復|退回|再試一次)", 0.5, "觀察到使用者表示需要重做或結果不如預期"),
        ],
        "completion": [
            _t("done.user", "user", r"(完成了|可以了|沒問題|通過了|收工|謝謝|\bdone\b|lgtm|ok了)", 0.4, "觀察到使用者在結尾表示完成或滿意", position="last", max_per_session=1)
        ],
        # C 層：規則只是 LLM 不可用時的粗略後備
        "problem_definition": [_t("problem.user", "user", r"(需求|目標|問題是|現況|希望|期望|限制|條件)", 0.4, "觀察到使用者描述需求、目標或限制", llm_confirm=False, max_per_session=1)],
        "context_building": [_t("context.user", "user", r"(@[\w./\\-]+|\.(md|py|ts|vue|json|sql)\b|docs/|apps/|參考|依據|附上|如下)", 0.4, "觀察到使用者提供檔案或背景參照", llm_confirm=False, max_per_session=1)],
        "critical_thinking": [_t("critical.user", "user", r"(為什麼|是否|真的嗎|有沒有問題|風險|不對|錯了|確定嗎|why|are you sure)", 0.35, "觀察到使用者質疑或檢視回應", llm_confirm=False, max_per_session=1)],
        "decision_making": [_t("decision.user", "user", r"(比較|選擇|方案|優缺點|取捨|trade-?off|哪個|建議用)", 0.4, "觀察到使用者比較方案或做出選擇", llm_confirm=False, max_per_session=1)],
    }
    out = {}
    for b in feasibility.BEHAVIORS:
        if b.key == "task_category":
            continue
        out[b.key] = {
            "detection_mode": LEVEL_MODE.get(b.level, "off"),
            "level": b.level,
            "definition": _DEFINITIONS.get(b.key, b.label),
            "rules": rules.get(b.key, []),
        }
    return out


_DEFINITIONS = {
    "task_planning": "在動手前先規劃：要求或提出計畫、步驟、待辦，或使用規劃類工具。",
    "decomposition": "把任務拆成子任務或階段。",
    "result_verification": "要求或回報測試、驗證、檢查結果的跡象（資料沒有指令內容，無法判定是否通過）。",
    "requirement_refinement": "在後續輪次修正、補充或改變先前的需求。",
    "review": "要求或進行程式碼／成果審查。",
    "rework": "因結果不符預期而重做、回復或反覆修改同一處。",
    "completion": "任務結尾表示完成、滿意或確認可以結束。",
    "problem_definition": "清楚描述要解決的問題、目標、現況或限制。",
    "context_building": "提供背景資訊：檔案、路徑、文件、先前決定等參照。",
    "critical_thinking": "質疑、檢視或挑戰 AI 的回應與假設。",
    "decision_making": "比較方案、評估取捨並做出選擇。",
}

DEFAULT_PARAMS = {
    "coverage_threshold": 0.5, "min_tasks": 5, "max_candidates_per_behavior": 5, "max_user_snippets": 6, "snippet_chars": 400,
    # 計分參數（scoring.DEFAULTS 的同名預設值；缺少時引擎會用預設值補上，舊版本規則集不受影響）
    "min_eligible": 3, "present_min_confidence": 0.3, "fallback_weight": 0.0,
}


def default_rules_payload() -> dict:
    return {"behaviors": default_behaviors()}


def checksum(params: dict, rules: dict) -> str:
    return hashlib.sha256(json.dumps({"p": params, "r": rules}, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()[:16]


def seed_default_rule_set(pools: Pools) -> int | None:
    """確保存在含行為規則的預設規則集：若啟用中的規則集沒有任何行為規則（初始 v1），新增 v2 並啟用。
    已有行為規則的規則集不會被動到（內容不可變，要改請新增版本）。回傳新增的 id，沒新增則 None。"""
    with pools.write.connection() as conn:
        active = dict_exec(conn, "SELECT id, version, rules, params FROM coach_rule_set WHERE is_active").fetchone()
        if conn.execute("SELECT 1 FROM coach_rule_set WHERE jsonb_exists(rules, 'behaviors') LIMIT 1").fetchone():
            return None
        version = (conn.execute("SELECT coalesce(max(version), 0) + 1 FROM coach_rule_set").fetchone()[0])
        params = {**DEFAULT_PARAMS, **((active or {}).get("params") or {})}
        rules = default_rules_payload()
        conn.execute("UPDATE coach_rule_set SET is_active = false WHERE is_active")
        row = conn.execute(
            "INSERT INTO coach_rule_set (version, name, params, rules, is_active, created_by, checksum) "
            "VALUES (%s, %s, %s::jsonb, %s::jsonb, true, 'system', %s) RETURNING id",
            (version, f"v{version} 預設規則（分層偵測）", json.dumps(params), json.dumps(rules, ensure_ascii=False), checksum(params, rules)),
        ).fetchone()
        return row[0]


# ------------------------------------------------------------------ 引擎

@dataclass
class Msg:
    id: int
    external_id: str
    role: str
    ts: object
    model: str | None
    skill: str | None
    command: str | None
    sidechain: bool
    text: str


@dataclass
class Tool:
    tool_use_id: str
    message_id: int
    name: str
    file_path: str | None
    skill_name: str | None


@dataclass
class SessionData:
    session_id: str
    source: str
    user_id: int
    messages: list[Msg] = field(default_factory=list)
    tools: list[Tool] = field(default_factory=list)

    def user_turns(self) -> list[Msg]:
        return [m for m in self.messages if m.role == "user" and not m.sidechain and m.text.strip()]


@dataclass
class Candidate:
    """規則找到的一筆候選證據。llm_confirm 為真且該行為是 rule_then_llm 時會送 LLM 確認。"""
    behavior: str
    rule_key: str
    evidence_type: str
    observation: str
    rule_conf: float
    message_id: int | None
    tool_use_id: str | None
    turn_id: str | None
    ts: object
    llm_confirm: bool = False
    snippet: str = ""


def _msg_by_id(sd: SessionData) -> dict[int, Msg]:
    return {m.id: m for m in sd.messages}


def run_rules(sd: SessionData, behavior: str, spec: dict) -> list[Candidate]:
    """對一個 session、一個行為套用規則，回傳候選（尚未決定是否入庫）。確定性、無副作用。"""
    out: list[Candidate] = []
    hits_by_rule: dict[str, int] = {}
    msgs = _msg_by_id(sd)
    users = sd.user_turns()
    snippet_chars = 300

    def add(rule: dict, *, evidence_type=None, obs=None, message_id=None, tool_use_id=None, text="", **fmt):
        key = rule["key"]
        if hits_by_rule.get(key, 0) >= int(rule.get("max_per_session", 3)):
            return
        hits_by_rule[key] = hits_by_rule.get(key, 0) + 1
        m = msgs.get(message_id) if message_id is not None else None
        o = obs if obs is not None else rule["observation"].format(**fmt) if fmt else rule["observation"]
        out.append(Candidate(
            behavior=behavior, rule_key=key, evidence_type=evidence_type or rule["evidence_type"], observation=o[:280],
            rule_conf=float(rule["confidence"]), message_id=message_id, tool_use_id=tool_use_id,
            turn_id=m.external_id if m else None, ts=m.ts if m else None, llm_confirm=bool(rule.get("llm_confirm")), snippet=(text or "")[:snippet_chars],
        ))

    deferred: list[dict] = []
    for rule in spec.get("rules", []):
        kind = rule["kind"]
        if rule.get("requires_rules"):
            deferred.append(rule)
            continue
        if kind in ("text", "multi_turn_text"):
            pat = re.compile(rule["pattern"], re.IGNORECASE)
            pool = users if rule["role"] == "user" else [m for m in sd.messages if m.role == "assistant" and m.text.strip()]
            if kind == "multi_turn_text":
                pool = users[1:]
            if rule.get("position") == "last":
                pool = pool[-1:]
            for m in pool:
                if pat.search(m.text):
                    add(rule, message_id=m.id, text=m.text)
        elif kind == "tool":
            names = {n.lower() for n in rule["names"]}
            for t in sd.tools:
                if t.name.lower() in names:
                    add(rule, tool_use_id=t.tool_use_id, message_id=t.message_id, name=t.name)
        elif kind == "tool_skill":
            pat = re.compile(rule["skill_pattern"], re.IGNORECASE)
            for t in sd.tools:
                if t.skill_name and pat.search(t.skill_name):
                    add(rule, tool_use_id=t.tool_use_id, message_id=t.message_id, skill=t.skill_name)
        elif kind == "skill":
            seen: set[str] = set()
            for t in sd.tools:
                if t.skill_name and ("t:" + t.skill_name) not in seen:
                    seen.add("t:" + t.skill_name)
                    add(rule, obs=f"觀察到呼叫 Skill「{t.skill_name}」", tool_use_id=t.tool_use_id, message_id=t.message_id)
            for m in sd.messages:
                if m.skill and ("a:" + m.skill) not in seen:
                    seen.add("a:" + m.skill)
                    add(rule, obs=f"觀察到回應歸屬於 Skill「{m.skill}」", evidence_type="message_meta", message_id=m.id)
                if m.command and m.role == "user" and ("c:" + m.command) not in seen:
                    seen.add("c:" + m.command)
                    add(rule, obs=f"觀察到以斜線指令「/{m.command}」觸發", evidence_type="message_meta", message_id=m.id)
        elif kind == "sidechain":
            side = [m for m in sd.messages if m.sidechain and m.role == "assistant"]
            if side:
                add(rule, message_id=side[0].id, n=len(side))
        elif kind == "model":
            models: list[tuple[str, Msg]] = []
            for m in sd.messages:
                if m.role == "assistant" and m.model and (not models or models[-1][0] != m.model):
                    models.append((m.model, m))
            for i, (name, m) in enumerate(models):
                add(rule, obs=(f"觀察到使用模型「{name}」" if i == 0 else f"觀察到切換模型「{models[i-1][0]}」→「{name}」"), message_id=m.id)
        elif kind == "repeat_file":
            by_file: dict[str, list[Tool]] = {}
            for t in sd.tools:
                if t.file_path:
                    by_file.setdefault(t.file_path, []).append(t)
            for fp in sorted(by_file):
                ts = by_file[fp]
                if len(ts) >= int(rule.get("min_count", 3)):
                    add(rule, tool_use_id=ts[-1].tool_use_id, message_id=ts[-1].message_id, count=len(ts))
        elif kind == "tool_summary":
            names: dict[str, int] = {}
            for t in sd.tools:
                names[t.name] = names.get(t.name, 0) + 1
            if names:
                top = "、".join(f"{k}×{v}" for k, v in sorted(names.items(), key=lambda kv: (-kv[1], kv[0]))[:5])
                add(rule, obs=f"觀察到使用 {sum(names.values())} 次工具（{top}）", message_id=None)
        else:
            raise ValueError(f"未知的規則種類：{kind}")

    # requires_rules：前面的規則有命中才成立（例如『執行了指令類工具』需搭配驗證相關文字）
    for rule in deferred:
        if not any(hits_by_rule.get(k, 0) > 0 for k in rule["requires_rules"]):
            continue
        names = {n.lower() for n in rule["names"]}
        for t in sd.tools:
            if t.name.lower() in names:
                add(rule, tool_use_id=t.tool_use_id, message_id=t.message_id, name=t.name)
    return out
