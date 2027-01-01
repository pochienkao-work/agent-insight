"""改善建議引擎（FR-301、FR-303）。

原則（spec §2「高質量建議報告」六點）
  1. 每項建議都有證據參照與信心值；沒有可靠評估資料的領域**不產生建議**（無證據不產出），並列入 notEvaluated 說明原因。
  2. 區分觀察事實（observation，**一律由程式以數字產生，不由 LLM 生成**）／分析判斷（judgement）／建議行動（action）。
  3. 揭露覆蓋：資料不足不下結論。
  4. 建議行動具體可執行（步驟、可複製的提示、可建立的 Skill）。
  5. 附免責聲明；不以用量當能力（成本建議是效率估算，明確標示前提）。
  6. 人工審閱「合理且可行」→ 由使用者回饋（FR-304）與管理員抽樣審閱。
judgement／action 預設為範本；LLM 可用時（purpose=recommendation，輸入只有結構化摘要，不含對話）改寫成更貼近情境，輸出經驗證，失敗即退回範本。
"""
from __future__ import annotations

import json
import re
from collections import defaultdict
from dataclasses import dataclass, field

from .analysis import TaskFeature
from .llm import Gateway
from .llm import prompts
from .profile import RELIABLE_CATEGORY_CONFIDENCE  # noqa: F401  (保持與輪廓同一個可信度口徑)
from .scoring import DISCLAIMER, ScoringResult, merged_params

REC_FORMULA_VERSION = "r1"
LOW_RATIO = 0.6          # 行為比率低於『目標比率 × 此值』才建議
HIGH_RATIO = 0.3         # 低於『目標比率 × 此值』為高優先
PRICE_RATIO = 3.0        # 單價達同來源最低單價的幾倍以上才視為高階模型
SIMPLE_MAX_TURNS = 2     # 簡單任務：使用者輪數 ≤、工具呼叫 ≤
SIMPLE_MAX_TOOLS = 3
MIN_COST_USD = 0.5       # 簽估的總費用低於此值不建議（金額太小沒有意義）

AREA_LABEL = {
    "task_planning": "任務規劃", "decomposition": "問題拆解", "verification": "結果驗證",
    "agent_selection": "Agent 選擇", "skill_utilization": "Skill 運用", "cost_efficiency": "成本效率",
}
AREA_PHASE = {"task_planning": 1, "decomposition": 1, "verification": 2, "skill_utilization": 3, "agent_selection": 3, "cost_efficiency": 3}
PHASE_LABEL = {1: "任務規劃", 2: "執行品質", 3: "Agent 協作"}
AREAS = tuple(AREA_LABEL)
#: 以比率觸發的領域 → (維度, 行為)
RATE_AREAS = {
    "task_planning": ("working", "task_planning"), "decomposition": ("thinking", "decomposition"),
    "verification": ("working", "result_verification"), "skill_utilization": ("collaboration", "skill_invocation"),
}
BANNED = ("不擅長", "能力不足", "沒有能力", "偷懶", "很笨", "不夠努力", "差勁", "績效", "排名", "懲處")


@dataclass
class Rec:
    user_id: int
    area: str
    phase: int
    priority: str
    observation: str
    judgement: str
    action: str
    evidence: list[dict]
    confidence: float
    basis: str
    generated_by: str = "template"
    llm_call_id: int | None = None
    estimate: dict | None = None
    facts: dict = field(default_factory=dict)


@dataclass
class UserRecs:
    recs: list[Rec] = field(default_factory=list)
    not_evaluated: list[dict] = field(default_factory=list)


@dataclass
class CostRow:
    session_id: str
    cost: float
    model: str | None
    out_price: float | None


# ------------------------------------------------------------------ 範本

_JUDGE = {
    "task_planning": "規劃跡象偏少：較多任務可能是直接要求 Agent 動手，沒有先確認範圍與步驟。這是依紀錄做的推論，不代表沒有在腦中規劃。",
    "decomposition": "拆解跡象偏少：複雜任務可能一次交給 Agent，沒有先分成可單獨驗收的小步驟。",
    "verification": "驗證跡象偏少：較多任務在修改後沒有明確要求或回報測試／檢查。系統只看得到有沒有驗證的跡象，看不到測試是否通過。",
    "skill_utilization": "Skill 的運用還有空間：較複雜的任務較少呼叫 Skill，或有被提及卻沒有被呼叫的 Skill。",
    "agent_selection": "同一件事在短時間內交給了不同的 Agent，可能是在比較結果，也可能是沒有先決定分工。",
    "cost_efficiency": "部分簡單任務使用了單價明顯較高的模型，可能有調整空間。這是效率的估算，不是對使用方式的評價。",
}
_ACTION = {
    "task_planning": (
        "1. 下次遇到需要多個步驟的任務（例如會修改 3 個以上檔案、或預期超過 5 輪對話），先請 Agent「只輸出計畫，不要動手」。\n"
        "2. 計畫要包含：目標、子任務清單、執行順序、預期產出、驗收標準。\n"
        "3. 你確認或修改計畫後，再說「開始執行」。\n"
        "4. 可把這段做成固定開場白，或建立一個 Task Planning Skill 重複使用。"),
    "decomposition": (
        "1. 把大任務拆成每個可在 1–2 輪內完成、並能單獨驗收的子任務。\n"
        "2. 請 Agent 先列出子任務與相依關係，再逐一執行。\n"
        "3. 每完成一項就確認結果，再進下一項；不要一次要求整個模組。"),
    "verification": (
        "1. 每次修改完成後，固定追加：「請執行相關測試／建置，並貼出指令與完整結果」。\n"
        "2. 重要變更建立一個 QA Reviewer Skill，讓 Agent 在回報完成前先自我檢查。\n"
        "3. 請以你親眼看到的測試結果為準——系統無法確認測試是否真的通過。"),
    "skill_utilization": (
        "1. 挑出你最常重複的 1–2 種工作流程（例如規劃、除錯、審查），各建立一個 Skill。\n"
        "2. 在複雜任務開始時明確呼叫它，而不是每次重新描述流程。\n"
        "3. 若有被提及卻沒有被呼叫的 Skill，先確認它是否已安裝在該 Agent 的 skills 目錄、名稱是否正確。"),
    "agent_selection": (
        "1. 同一個任務先決定由哪個 Agent 負責；若要比較兩個 Agent，把各自的結果與取捨記下來，而不是各自重做一遍。\n"
        "2. 可依任務類型分工，例如規劃交給 A、實作交給 B、審查交給 C。"),
    "cost_efficiency": (
        "1. 簡單任務（短對話、少量工具呼叫）先用同一來源中較低階的模型，結果不足再升級。\n"
        "2. 為自己寫一條簡單規則，例如：問答與小修改用低階模型；架構設計與大型重構用高階模型。\n"
        "3. 實際切換前先用一兩個任務比較結果品質，再決定是否採用。"),
}


def _pct(v: float) -> str:
    return f"{round(v * 100)}%"


def _confidence(basis: str, n: float, area: str) -> float:
    cap = 0.6 if area == "verification" else (0.9 if basis == "fact" else 0.8)
    return round(min(cap, 0.5 + 0.3 * min(1.0, n / 20.0)), 2)


def _priority(ratio: float | None) -> str:
    if ratio is None:
        return "low"
    return "high" if ratio < HIGH_RATIO else ("medium" if ratio < LOW_RATIO else "low")


# ------------------------------------------------------------------ 觸發

def _comp(scores_user: dict, dim: str, behavior: str) -> dict | None:
    s = scores_user.get(dim)
    return next((c for c in (s.components if s else []) if c["behavior"] == behavior), None)


def _basis_of(tasks: list[TaskFeature], eval_by: dict, behavior: str) -> str:
    bases = {eval_by[(t.session_id, behavior)].basis for t in tasks if (t.session_id, behavior) in eval_by}
    return "fact" if bases and bases <= {"fact"} else "llm"


def _rate_rec(uid, area, tasks, scores_user, eval_by, p) -> tuple[Rec | None, dict | None]:
    dim, behavior = RATE_AREAS[area]
    c = _comp(scores_user, dim, behavior)
    label = AREA_LABEL[area]
    if c is None or not c.get("usedInScore"):
        why = (c or {}).get("reason") or "沒有可評估的資料"
        return None, {"area": area, "label": label, "reason": why}
    rate, target = c["rate"], c["target"]
    ratio = rate / target if target else None
    if ratio is None or ratio >= LOW_RATIO:
        return None, None            # 評估過了、沒有問題：不產生建議，也不算『未評估』
    basis = _basis_of(tasks, eval_by, behavior)
    without = [t for t in sorted(tasks, key=lambda t: (t.started_at is None, t.started_at), reverse=True)
               if (t.session_id, behavior) in eval_by and eval_by[(t.session_id, behavior)].basis in ("fact", "llm")
               and not eval_by[(t.session_id, behavior)].present][:5]
    obs = (f"在 {c['classTasks']} 個適用任務中，可可靠評估的有 {round(c['weight'])} 個，其中 {c['presentTasks']} 個（{_pct(rate)}）"
           f"觀察到{label}的跡象；參考比率為 {_pct(target)}。")
    evidence = [
        {"type": "rate", "behavior": behavior, "dimension": dim, "rate": rate, "target": target, "eligibleTasks": round(c["weight"]),
         "presentTasks": c["presentTasks"], "explorer": {"behavior": behavior}},
        {"type": "sessions_without", "behavior": behavior, "sessions": [t.session_id for t in without]},
    ]
    judgement = _JUDGE[area]
    action = _ACTION[area]
    return Rec(uid, area, AREA_PHASE[area], _priority(ratio), obs, judgement, action, evidence, _confidence(basis, c["weight"], area), basis,
               facts={"rate": rate, "target": target, "n": c["weight"], "label": label}), None


def _skill_mismatch(uid, skills: dict, p) -> list[dict]:
    """被提及（≥3 次）但從未被呼叫的 Skill（事實）。"""
    out = []
    for (u, source, name), (called, attributed, mentioned) in sorted(skills.items()):
        if u == uid and called == 0 and attributed == 0 and mentioned >= 3:
            out.append({"type": "skill_stat", "skill": name, "source": source, "called": called, "mentioned": mentioned})
    return out[:5]


def _agent_selection(uid, strategy: dict | None) -> Rec | None:
    rd = (strategy or {}).get("repeatedDelegation") or {}
    if not rd or rd.get("pairs", 0) < 2:
        return None
    pairs = rd["pairs"]
    obs = f"觀察到 {pairs} 組任務在 2 小時內、以相似的第一則訊息分別交給不同的 Agent（判斷方式：字元二元組相似度 ≥ 0.6）。"
    ev = [{"type": "repeated_delegation", "pairs": rd.get("examples", [])[:3], "total": pairs, "definition": rd.get("definition")}]
    return Rec(uid, "agent_selection", 3, "medium" if pairs >= 5 else "low", obs, _JUDGE["agent_selection"], _ACTION["agent_selection"], ev,
               _confidence("fact", pairs * 4, "agent_selection"), "fact", facts={"pairs": pairs, "label": "Agent 選擇"})


def _cost(uid, tasks, costs: dict[str, CostRow]) -> Rec | None:
    rows = [(t, costs[t.session_id]) for t in tasks if t.session_id in costs and costs[t.session_id].out_price]
    if not rows:
        return None
    min_price: dict[str, float] = {}
    for t, c in rows:
        min_price[t.source] = min(min_price.get(t.source, c.out_price), c.out_price)
    cand = []
    for t, c in rows:
        ratio = c.out_price / min_price[t.source] if min_price[t.source] else 1.0
        if t.user_turns <= SIMPLE_MAX_TURNS and t.tool_calls <= SIMPLE_MAX_TOOLS and ratio >= PRICE_RATIO and c.cost > 0:
            cand.append((t, c, ratio))
    total = sum(c.cost for _, c, _ in cand)
    if len(cand) < 3 or total < MIN_COST_USD:
        return None
    saving = sum(c.cost * (1 - 1 / r) for _, c, r in cand)
    avg_ratio = sum(r for _, _, r in cand) / len(cand)
    obs = (f"有 {len(cand)} 個簡單任務（使用者輪數 ≤ {SIMPLE_MAX_TURNS}、工具呼叫 ≤ {SIMPLE_MAX_TOOLS}）使用了單價為同來源最低單價 "
           f"{round(avg_ratio, 1)} 倍（含）以上的模型，合計費用約 {total:.2f} USD。")
    est = {"currency": "USD", "candidateTasks": len(cand), "currentCost": round(total, 4), "estimatedSavings": round(saving, 4),
           "assumptions": ["以輸出單價（output_per_mtok）比較模型階層，高於同來源最低單價 3 倍視為高階",
                           "假設改用同來源最低階模型後用量不變、品質足以完成簡單任務（未驗證）",
                           "只計有 token 用量與單價的回應；沒有價格的模型不計入", "金額為估算，不是帳單"]}
    ev = [{"type": "cost", "sessions": [t.session_id for t, _, _ in sorted(cand, key=lambda x: -x[1].cost)[:5]], "candidateTasks": len(cand)}]
    return Rec(uid, "cost_efficiency", 3, "medium" if saving >= 5 else "low", obs, _JUDGE["cost_efficiency"], _ACTION["cost_efficiency"], ev,
               _confidence("fact", len(cand), "cost_efficiency"), "fact", estimate=est, facts={"candidates": len(cand), "savings": round(saving, 2), "label": "成本效率"})


# ------------------------------------------------------------------ LLM 改寫（可選）

def _numbers(text: str) -> set[str]:
    return set(re.findall(r"\d+(?:\.\d+)?", text))


def validate_rewrite(observation: str):
    allowed = _numbers(observation)

    def _v(obj: dict) -> dict:
        j, a = str(obj["judgement"]).strip(), str(obj["action"]).strip()
        if not j or not a or len(j) > 400 or len(a) > 700:
            raise ValueError("judgement／action 不可為空且需在長度限制內")
        for text in (j, a):
            if any(b in text for b in BANNED):
                raise ValueError("含有評價個人能力或績效的字眼")
            extra = {n for n in _numbers(text) if n not in allowed and float(n) > 10}
            if extra:
                raise ValueError("出現觀察事實中沒有的數字（疑似編造）")
        return {"judgement": j, "action": a}
    return _v


def _polish(rec: Rec, gw: Gateway) -> Rec:
    if not gw.available("recommendation"):
        return rec
    user = json.dumps({"area": AREA_LABEL[rec.area], "observation": rec.observation, "facts": rec.facts, "templateJudgement": rec.judgement,
                       "templateAction": rec.action}, ensure_ascii=False)
    res = gw.call_json("recommendation", prompts.PROMPT_VERSIONS["recommendation"], prompts.SYSTEM_RECOMMENDATION, user, validate_rewrite(rec.observation))
    if res is None:
        return rec
    out, call_id = res
    rec.judgement, rec.action, rec.generated_by, rec.llm_call_id = out["judgement"], out["action"], "llm", call_id
    return rec


# ------------------------------------------------------------------ 彙整

def compute(
    tasks: list[TaskFeature], sc: ScoringResult, profiles: dict[int, dict], skills: dict, costs: dict[str, CostRow], rule_params: dict | None, gw: Gateway,
) -> dict[int, UserRecs]:
    p = merged_params(rule_params)
    eval_by = {(e.session_id, e.behavior): e for e in sc.evals}
    by_user: dict[int, list[TaskFeature]] = defaultdict(list)
    for t in tasks:
        by_user[t.user_id].append(t)
    scores_by_user: dict[int, dict] = defaultdict(dict)
    for s in sc.scores:
        scores_by_user[s.user_id][s.dimension] = s
    out: dict[int, UserRecs] = {}
    for uid, ts in sorted(by_user.items()):
        ur = UserRecs()
        if len(ts) < p["min_tasks"]:
            ur.not_evaluated = [{"area": a, "label": AREA_LABEL[a], "reason": f"任務數 {len(ts)} 低於最少 {p['min_tasks']} 個，資料不足不下結論"} for a in AREAS]
            out[uid] = ur
            continue
        for area in RATE_AREAS:
            rec, why = _rate_rec(uid, area, ts, scores_by_user[uid], eval_by, p)
            if why:
                ur.not_evaluated.append(why)
            if area == "skill_utilization":
                mm = _skill_mismatch(uid, skills, p)
                if mm and rec is None:
                    names = "、".join(f"「{m['skill']}」" for m in mm[:3])
                    rec = Rec(uid, area, 3, "low", f"Skill {names} 被提及 {sum(m['mentioned'] for m in mm[:3])} 次，但沒有任何一次被呼叫（含讀取 SKILL.md 的推估）。",
                              _JUDGE[area], _ACTION[area], mm, _confidence("fact", sum(m["mentioned"] for m in mm), area), "fact", facts={"skills": [m["skill"] for m in mm], "label": "Skill 運用"})
                    ur.not_evaluated = [x for x in ur.not_evaluated if x["area"] != area]
                elif mm and rec is not None:
                    rec.evidence.extend(mm)
            if rec is not None:
                ur.recs.append(rec)
        sel = _agent_selection(uid, (profiles.get(uid) or {}).get("strategy"))
        if sel:
            ur.recs.append(sel)
        cost = _cost(uid, ts, costs)
        if cost:
            ur.recs.append(cost)
        elif not costs:
            ur.not_evaluated.append({"area": "cost_efficiency", "label": AREA_LABEL["cost_efficiency"], "reason": "沒有 token 用量與單價資料（例如 Gemini／Copilot 不提供），無法估算"})
        # 最弱的在前：優先度 → 信心高的在前 → 領域固定順序（確定性）
        order = {"high": 0, "medium": 1, "low": 2}
        ur.recs.sort(key=lambda r: (order[r.priority], -r.confidence, AREAS.index(r.area)))
        ur.recs = [_polish(r, gw) for r in ur.recs]
        out[uid] = ur
    return out


def plan_items(recs: list[Rec]) -> list[dict]:
    """個人改善計畫項目：三階段固定順序（任務規劃 → 執行品質 → Agent 協作），階段內依優先度（最弱項目在前）。"""
    order = {"high": 0, "medium": 1, "low": 2}
    items = [{"area": r.area, "phase": r.phase, "title": f"改善{AREA_LABEL[r.area]}", "action": r.action, "priority": r.priority} for r in recs]
    return sorted(items, key=lambda i: (i["phase"], order[i["priority"]], AREAS.index(i["area"])))


DISCLAIMER_TEXT = DISCLAIMER


_COST_SQL = """
SELECT m.session_id, m.model, sum(
         CASE WHEN p.id IS NULL THEN 0 ELSE
           (u.input_tokens * p.input_per_mtok + u.output_tokens * p.output_per_mtok
            + u.cache_creation_tokens * p.cache_write_per_mtok + u.cache_read_tokens * p.cache_read_per_mtok) / 1000000.0 END)::float AS cost,
       max(p.output_per_mtok)::float AS out_price
FROM public.message m
JOIN public.session s ON s.session_id = m.session_id
JOIN public.usage u ON u.message_id = m.id
LEFT JOIN LATERAL (
  SELECT mp.* FROM public.model_price mp WHERE mp.model = m.model AND mp.effective_from <= m.ts ORDER BY mp.effective_from DESC LIMIT 1
) p ON true
WHERE s.first_ts >= %(f)s AND s.first_ts < %(t)s AND m.role = 'assistant' AND coalesce(m.model, '') <> '<synthetic>'
GROUP BY m.session_id, m.model
"""


def load_costs(pools, period_from, period_to) -> dict[str, CostRow]:
    """每個 session 的費用（只計有 token 用量且有單價的回應）與主要模型的輸出單價。只讀取，不寫入。"""
    from ..db import dict_exec

    best: dict[str, CostRow] = {}
    total: dict[str, float] = defaultdict(float)
    with pools.read.connection() as conn:
        for r in dict_exec(conn, _COST_SQL, {"f": period_from, "t": period_to}):
            total[r["session_id"]] += r["cost"] or 0.0
            cur = best.get(r["session_id"])
            if cur is None or (r["cost"] or 0.0) > cur.cost:
                best[r["session_id"]] = CostRow(r["session_id"], r["cost"] or 0.0, r["model"], r["out_price"])
    return {sid: CostRow(sid, round(total[sid], 6), row.model, row.out_price) for sid, row in best.items() if row.out_price}
