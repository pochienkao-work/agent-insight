"""協作總覽 AI 分析（規格 coach-ai-analysis-20261111）：LLM 對每位使用者六張協作總覽卡片各產出一份改善意見。

設計重點
- 輸入＝該使用者協作總覽（最新成功批次的 dashboard）六張卡片『當時內容』；**不含姓名、帳號**，只以 subjectCode 標識（D5）。
- 每張卡片各自呼叫一次 LLM：輸入只有該卡片自己的資料，各卡片不會互相干擾；某張失敗不影響其他張（驗證器另擋下提及他卡名稱）。
- 只存 LLM 產出的意見，**不存輸入內容**；每次執行都新增一版，歷史版本永久保留（D9、D16）。
- 單張卡片失敗：輸出不合格時自動重試一次（傳輸層錯誤 Gateway 內已重試過，不再重複），仍失敗就記錄失敗並繼續其他人（D17）。
- 同一時間只允許一個分析執行（partial unique index）；程序重啟時殘留的 running 視為中斷。
"""
from __future__ import annotations

import json
import logging
import re
import threading
from datetime import date, datetime, timedelta, timezone
from typing import Callable
from zoneinfo import ZoneInfo

import psycopg.errors

from ..config import Settings
from ..db import Pools, dict_exec
from . import batch, reports
from .llm import Gateway
from .llm.prompts import COLLAB_CARDS, COLLAB_MIN_MAX_TOKENS, PROMPT_VERSIONS, system_collab_card, validate_collab_card

log = logging.getLogger("amw.coach.ai")

PURPOSE = "collab_analysis"
TRIGGERS = ("manual_all", "manual_selected", "with_batch", "independent")
MIN_OUTPUT_TOKENS = COLLAB_MIN_MAX_TOKENS  # 單張卡片最多 5 點（含思考型模型的思考 token）

#: 自動觸發（隨批次、獨立排程）與手動觸發都在背景執行緒執行分析；測試設為 False 以同步執行。
BACKGROUND = True
RETRY_MINUTES = batch.SCHEDULE_RETRY_MINUTES

MASK = "[已遮罩]"
REASON_NO_DATA = "沒有可分析的資料：尚未執行過分析批次，或這位使用者在此批次沒有可分析的任務"
REASON_ALL_INSUFFICIENT = "資料不足：六張卡片都沒有足夠的資料可分析"
RETRY_HINT = ("\n\n【重試提醒】上一次的輸出不合格（不是合法 JSON 或不符合格式）。請重新輸出：只輸出一個 JSON 物件；"
              "字串內不要使用半形雙引號（需要引用請用「」）、不要換行；確認括號與逗號完整；每張卡片 3 到 5 點、每點精簡。")
REASON_LLM_FAILED = "LLM 分析失敗（輸出不合格或服務無回應），已重試仍未成功"


class LLMUnavailable(RuntimeError):
    """目前設定下 collab_analysis 不可用（LLM 未啟用、雲端未允許、設定不完整）。"""


# ---------------------------------------------------------------- 輸入

def _insufficient_cards(blocks: dict[str, dict]) -> set[str]:
    """資料不足的卡片代號（分數為 null、沒有內容或明確標示不足）。"""
    out: set[str] = set()
    for key in COLLAB_CARDS:
        b = blocks.get(key)
        if not b:
            out.add(key)
        elif key == "collaboration_score":
            if b.get("overall") is None:
                out.add(key)
        elif key in ("thinking", "working", "agent_collaboration"):
            if b.get("score") is None:
                out.add(key)
        elif key == "improvement_coach":
            if not b.get("top"):
                out.add(key)
        elif key == "behavior_evolution":
            if not b.get("available"):
                out.add(key)
    return out


def _scrub(text: str, names: list[str]) -> str:
    """防禦性遮罩：若姓名／帳號意外出現在內容中，一律換成遮罩文字。"""
    for n in names:
        n = (n or "").strip()
        if len(n) >= 2:
            text = re.sub(re.escape(n), MASK, text, flags=re.IGNORECASE)
    return text


def _user_names(pools: Pools, user_id: int) -> list[str]:
    with pools.write.connection() as conn:
        row = dict_exec(conn, "SELECT account, display_name FROM app_user WHERE id = %s", (user_id,)).fetchone()
    return [row["account"], row["display_name"]] if row else []


def build_input(pools: Pools, settings: Settings, user_id: int) -> dict:
    """取得該使用者六張卡片當時內容並去識別，每張卡片各自一份輸入（只含該卡片自己的資料）。

    回傳 dict：payloads（卡片代號→送 LLM 的 JSON 字串；無可分析內容時為 None）、reason、report_run_id、rule_version、insufficient。
    """
    content = reports.individual_content(pools, settings, user_id, "system")
    run = (content.get("meta") or {}).get("run")
    base = {"payloads": None, "reason": None, "report_run_id": run["id"] if run else None,
            "rule_version": (content.get("meta") or {}).get("ruleVersion"), "insufficient": set()}
    if not content.get("hasData"):
        return {**base, "reason": REASON_NO_DATA}
    dash = reports.dashboard_from_report(content)
    blocks = {b["key"]: b for b in dash["blocks"]}
    insufficient = _insufficient_cards(blocks)
    base["insufficient"] = insufficient
    if len(insufficient) == len(COLLAB_CARDS):
        return {**base, "reason": REASON_ALL_INSUFFICIENT}
    names = _user_names(pools, user_id)
    payloads = {}
    for key in COLLAB_CARDS:
        b = blocks.get(key) or {}
        # 去掉 key／title（標題含卡片名稱）；period 放在頂層
        data = {k: v for k, v in b.items() if k not in ("key", "title", "period")}
        payload = {"subject": dash["subjectCode"], "period": dash["meta"].get("period"), "card": key, "insufficient": key in insufficient, "data": data}
        payloads[key] = _scrub(json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str), names)
    return {**base, "payloads": payloads}


# ---------------------------------------------------------------- 單一使用者

def _make_gateway(pools: Pools, run_id: int | None) -> Gateway:
    # coach_llm_call.run_id 參照分析批次（coach_run），AI 分析的 run 是另一張表，故不帶 run_id；稽核仍會寫入 coach_llm_call。
    return Gateway(pools, run_id=None, client_factory=batch.LLM_CLIENT_FACTORY)


def _write_rows(pools: Pools, user_id: int, run_id: int, inp: dict, results: dict[str, tuple[dict | None, str | None, int | None]]) -> None:
    """results：卡片代號→(意見 dict 或 None, 失敗原因, llm_call_id)。"""
    rows = []
    for key in COLLAB_CARDS:
        points, error, call_id = results[key]
        ok = points is not None
        rows.append((user_id, key, run_id, inp["report_run_id"], inp["rule_version"], json.dumps(points, ensure_ascii=False) if ok else None,
                     "ok" if ok else "failed", None if ok else error, call_id if ok else None))
    with pools.write.connection() as conn:
        conn.cursor().executemany(
            "INSERT INTO coach_ai_analysis (user_id, card_key, run_id, report_run_id, rule_version, content, status, error, llm_call_id) "
            "VALUES (%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s)", rows)


def _fail_all(reason: str) -> dict:
    return {key: (None, reason, None) for key in COLLAB_CARDS}


def analyze_card(gateway: Gateway, key: str, payload: str, insufficient: bool) -> tuple[tuple[dict | None, str | None, int | None], bool]:
    """分析一張卡片。回傳 ((意見, 失敗原因, llm_call_id), 是否為傳輸層失敗)。傳輸層失敗＝LLM 連不上／逾時／不可用，後續卡片不必再試。"""
    validate = validate_collab_card(key, insufficient)
    system = system_collab_card(key)
    before = (gateway.stats["errors"], gateway.stats["unavailable"])
    result = None
    for attempt in (1, 2):
        before_invalid = gateway.stats["invalid"]
        # 溫度固定 0：同樣的輸入會得到同樣的輸出，所以重試時附上提醒（輸入因此不同）才有機會改善
        user = payload if attempt == 1 else payload + RETRY_HINT
        result = gateway.call_json(PURPOSE, PROMPT_VERSIONS[PURPOSE], system, user, validate, min_max_tokens=MIN_OUTPUT_TOKENS)
        if result is not None:
            break
        # 只有『輸出不合格』才值得再問一次；傳輸層錯誤 Gateway 已重試過、不可用也不會因重試而改變
        if gateway.stats["invalid"] == before_invalid:
            break
    if result is not None:
        out, call_id = result
        return (out, None, call_id), False
    detail = f"：{gateway.last_error}" if gateway.last_error else ""
    transport = (gateway.stats["errors"], gateway.stats["unavailable"]) != before
    return (None, (REASON_LLM_FAILED + detail)[:500], None), transport


def analyze_user(pools: Pools, settings: Settings, gateway: Gateway, user_id: int, run_id: int) -> bool:
    """分析一位使用者：六張卡片各呼叫一次 LLM 並寫入各自的結果；六張都成功才算成功。不拋出例外（失敗寫入失敗紀錄）。"""
    try:
        inp = build_input(pools, settings, user_id)
        if inp["payloads"] is None:
            _write_rows(pools, user_id, run_id, inp, _fail_all(inp["reason"]))
            return False
        results: dict[str, tuple[dict | None, str | None, int | None]] = {}
        transport_reason: str | None = None
        for key in COLLAB_CARDS:
            if transport_reason is not None:       # LLM 連不上：其餘卡片不再逐張等逾時
                results[key] = (None, transport_reason, None)
                continue
            results[key], transport = analyze_card(gateway, key, inp["payloads"][key], key in inp["insufficient"])
            if transport:
                transport_reason = results[key][1]
        _write_rows(pools, user_id, run_id, inp, results)
        return all(r[0] is not None for r in results.values())
    except Exception as e:  # noqa: BLE001  單人失敗不可中斷整批
        log.exception("ai analysis failed for user %s", user_id)
        try:
            _write_rows(pools, user_id, run_id, {"report_run_id": None, "rule_version": None}, _fail_all(f"分析時發生錯誤：{type(e).__name__}"))
        except Exception:  # noqa: BLE001
            log.exception("ai analysis could not record failure for user %s", user_id)
        return False


# ---------------------------------------------------------------- 執行（run）

def usable_tier(pools: Pools) -> tuple[str, dict] | None:
    return Gateway(pools, client_factory=batch.LLM_CLIENT_FACTORY).config.usable_tier(PURPOSE)


def all_user_ids(pools: Pools) -> list[int]:
    """全員＝所有啟用中的 Web 使用者。"""
    with pools.write.connection() as conn:
        return [r[0] for r in conn.execute("SELECT id FROM app_user WHERE is_active ORDER BY id").fetchall()]


def create_run(pools: Pools, *, trigger: str, triggered_by: str, scope: dict, total: int) -> int:
    """建立執行紀錄。已有執行中的分析拋 batch.RunInProgress；LLM 不可用拋 LLMUnavailable。"""
    if trigger not in TRIGGERS:
        raise ValueError(f"未知的觸發方式：{trigger}")
    usable = usable_tier(pools)
    if usable is None:
        raise LLMUnavailable("協作總覽 AI 分析目前不可用：請確認 LLM 已啟用、所選層級設定完整；選擇雲端時須先在 LLM 管理頁開啟 allow_cloud")
    tier = usable[0]
    try:
        with pools.write.connection() as conn:
            row = conn.execute(
                "INSERT INTO coach_ai_run (trigger, triggered_by, scope, tier, total) VALUES (%s,%s,%s::jsonb,%s,%s) RETURNING id",
                (trigger, triggered_by, json.dumps(scope), tier, total)).fetchone()
    except psycopg.errors.UniqueViolation as e:
        raise batch.RunInProgress("已有執行中的 AI 分析，請等它結束後再試") from e
    return row[0]


def execute_run(pools: Pools, settings: Settings, run_id: int, user_ids: list[int], *,
                gateway_factory: Callable[[Pools, int], Gateway] | None = None) -> dict:
    """逐一分析使用者；單人失敗不影響其他人。回傳最終的 run 資料。"""
    gateway = (gateway_factory or _make_gateway)(pools, run_id)
    ok = failed = 0
    error = None
    try:
        for uid in user_ids:
            if analyze_user(pools, settings, gateway, uid, run_id):
                ok += 1
            else:
                failed += 1
            with pools.write.connection() as conn:  # 進度即時更新（前端輪詢顯示）
                conn.execute("UPDATE coach_ai_run SET succeeded = %s, failed = %s WHERE id = %s", (ok, failed, run_id))
    except Exception as e:  # noqa: BLE001
        log.exception("ai analysis run %s aborted", run_id)
        error = f"{type(e).__name__}: {e}"[:300]
    status = "failed" if (error or ok == 0) else ("succeeded" if failed == 0 else "partial")
    with pools.write.connection() as conn:
        conn.execute("UPDATE coach_ai_run SET status = %s, succeeded = %s, failed = %s, error = %s, finished_at = now() WHERE id = %s",
                     (status, ok, failed, error, run_id))
    return get_run(pools, run_id)


def run_analysis(pools: Pools, settings: Settings, user_ids: list[int], *, trigger: str, triggered_by: str, scope: dict | None = None,
                 gateway_factory: Callable[[Pools, int], Gateway] | None = None) -> dict:
    """建立並同步執行一次分析。"""
    run_id = create_run(pools, trigger=trigger, triggered_by=triggered_by, scope=scope or {"all": True}, total=len(user_ids))
    return execute_run(pools, settings, run_id, user_ids, gateway_factory=gateway_factory)


def fail_stale_runs(pools: Pools) -> int:
    """程序啟動時：殘留的 running 一律視為中斷。"""
    with pools.write.connection() as conn:
        return conn.execute("UPDATE coach_ai_run SET status = 'failed', error = '分析中斷（程序重啟或異常結束）', finished_at = now() WHERE status = 'running'").rowcount


# ---------------------------------------------------------------- 查詢

def _run_row(r: dict) -> dict:
    return {"id": r["id"], "trigger": r["trigger"], "triggeredBy": r["triggered_by"], "scope": r["scope"], "tier": r["tier"], "status": r["status"],
            "total": r["total"], "succeeded": r["succeeded"], "failed": r["failed"], "startedAt": r["started_at"].isoformat(),
            "finishedAt": r["finished_at"].isoformat() if r["finished_at"] else None, "error": r["error"]}


def get_run(pools: Pools, run_id: int) -> dict:
    with pools.write.connection() as conn:
        r = dict_exec(conn, "SELECT * FROM coach_ai_run WHERE id = %s", (run_id,)).fetchone()
    if not r:
        raise batch.NotFound(f"找不到 AI 分析執行 #{run_id}")
    return _run_row(r)


def list_runs(pools: Pools, limit: int = 20) -> list[dict]:
    with pools.write.connection() as conn:
        rows = dict_exec(conn, "SELECT * FROM coach_ai_run ORDER BY started_at DESC, id DESC LIMIT %s", (limit,)).fetchall()
    return [_run_row(r) for r in rows]


def run_failures(pools: Pools, run_id: int) -> dict:
    """某次執行的失敗原因：整批錯誤（run.error）＋每位失敗使用者的原因（含失敗的卡片）。"""
    run = get_run(pools, run_id)
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT a.user_id, u.account, u.display_name, a.card_key, a.error "
            "FROM coach_ai_analysis a JOIN app_user u ON u.id = a.user_id "
            "WHERE a.run_id = %s AND a.status = 'failed' ORDER BY a.user_id, a.id", (run_id,)).fetchall()
    by_user: dict[int, dict] = {}
    for r in rows:
        u = by_user.setdefault(r["user_id"], {"userId": r["user_id"], "account": r["account"], "displayName": r["display_name"], "cards": [], "_reasons": []})
        u["cards"].append(r["card_key"])
        reason = r["error"] or REASON_LLM_FAILED
        if reason not in u["_reasons"]:
            u["_reasons"].append(reason)
    failures = []
    for u in by_user.values():
        u["reason"] = "；".join(u.pop("_reasons"))
        failures.append(u)
    return {"run": run, "failures": failures}


def running_run(pools: Pools) -> dict | None:
    with pools.write.connection() as conn:
        r = dict_exec(conn, "SELECT * FROM coach_ai_run WHERE status = 'running'").fetchone()
    return _run_row(r) if r else None


def latest_for_user(pools: Pools, user_id: int) -> dict:
    """每張卡片的最新一版（歷史版本只留存，不在此回傳）。state：ok／failed／running／none。"""
    with pools.write.connection() as conn:
        rows = dict_exec(
            conn,
            "SELECT DISTINCT ON (card_key) card_key, run_id, report_run_id, rule_version, content, status, error, created_at "
            "FROM coach_ai_analysis WHERE user_id = %s ORDER BY card_key, created_at DESC, id DESC", (user_id,)).fetchall()
    by_key = {r["card_key"]: r for r in rows}
    running = running_run(pools)
    cards: dict[str, dict] = {}
    for key in COLLAB_CARDS:
        r = by_key.get(key)
        if r is None:
            cards[key] = ({"state": "running", "reason": "AI 分析執行中，完成後會顯示在這裡"} if running
                          else {"state": "none", "reason": "尚未對這位使用者執行過協作總覽 AI 分析"})
            continue
        base = {"createdAt": r["created_at"].isoformat(), "runId": r["run_id"], "reportRunId": r["report_run_id"], "ruleVersion": r["rule_version"]}
        if r["status"] == "ok":
            cards[key] = {"state": "ok", "points": r["content"]["points"], **base}
        else:
            cards[key] = {"state": "failed", "reason": r["error"] or REASON_LLM_FAILED, **base}
    return {"cards": cards, "running": bool(running)}


# ---------------------------------------------------------------- 設定（存 coach_setting['ai_analysis']）
# 層級（local／cloud）沿用既有 LLM 設定：coach_setting['llm'].purposes.collab_analysis（見 get_tier／set_tier）。

def _default_settings(batch_hour: int) -> dict:
    return {"withBatch": False, "independent": {"enabled": False, "hour": min(batch_hour + 1, 23)}}


def get_settings(pools: Pools) -> dict:
    sched = batch.get_schedule(pools)
    out = _default_settings(int(sched["hour"]))
    with pools.write.connection() as conn:
        row = dict_exec(conn, "SELECT value FROM coach_setting WHERE key = 'ai_analysis'").fetchone()
    stored = (row["value"] if row else None) or {}
    out["withBatch"] = bool(stored.get("withBatch", out["withBatch"]))
    ind = stored.get("independent") or {}
    out["independent"] = {"enabled": bool(ind.get("enabled", False)), "hour": int(ind.get("hour", out["independent"]["hour"]))}
    return out


def set_settings(pools: Pools, with_batch: bool, independent_enabled: bool, independent_hour: int, updated_by: str) -> dict:
    if not 0 <= int(independent_hour) <= 23:
        raise ValueError("獨立排程的時間必須是 0 到 23 點")
    value = {"withBatch": bool(with_batch), "independent": {"enabled": bool(independent_enabled), "hour": int(independent_hour)}}
    with pools.write.connection() as conn:
        conn.execute(
            "INSERT INTO coach_setting (key, value, updated_by) VALUES ('ai_analysis', %s::jsonb, %s) "
            "ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now(), updated_by = excluded.updated_by",
            (json.dumps(value), updated_by))
    return value


def compute_warnings(batch_schedule: dict, settings: dict) -> list[str]:
    """僅提醒、不拒絕（D11）。獨立排程應晚於每日批次排程至少 1 小時，確保批次產生新結果後才分析。"""
    warnings: list[str] = []
    bh = int(batch_schedule["hour"])
    ind = settings["independent"]
    ih = int(ind["hour"])
    if ind["enabled"]:
        if ih < bh + 1:
            if bh >= 23:
                warnings.append(f"每日分析批次排在 {bh} 點，當天已沒有晚於它至少 1 小時的時間；獨立排程可能在批次完成前就執行，會分析到舊的批次結果")
            else:
                warnings.append(f"獨立排程（{ih} 點）應晚於每日分析批次（{bh} 點）至少 1 小時，建議設為 {bh + 1} 點之後，否則可能分析到舊的批次結果")
        if not batch_schedule["enabled"]:
            warnings.append("每日分析批次排程目前未啟用：獨立排程會使用現有最新的批次結果")
    if settings["withBatch"] and not batch_schedule["enabled"]:
        warnings.append("每日分析批次排程目前未啟用：「隨每日批次自動執行」不會被觸發")
    return warnings


def get_tier(pools: Pools) -> str:
    return Gateway(pools, client_factory=batch.LLM_CLIENT_FACTORY).config.tier_for(PURPOSE)


def set_tier(pools: Pools, tier: str, updated_by: str):
    """把『協作總覽 AI 分析』的層級寫進既有 LLM 設定；連線、模型、金鑰仍在 LLM 管理頁。不合法拋 ValueError。"""
    from .llm import config as llm_config

    if tier not in llm_config.TIERS:
        raise ValueError("層級必須是 local 或 cloud")
    cur = llm_config.load_config(pools)
    raw = {"enabled": cur.enabled, "allow_cloud": cur.allow_cloud, "purposes": {**cur.purposes, PURPOSE: tier}, "tiers": cur.tiers}
    return llm_config.save_config(pools, raw, updated_by)


# ---------------------------------------------------------------- 觸發

def _spawn(pools: Pools, settings: Settings, run_id: int, user_ids: list[int]) -> None:
    if not BACKGROUND:
        execute_run(pools, settings, run_id, user_ids)
        return
    threading.Thread(target=execute_run, args=(pools, settings, run_id, user_ids), name=f"coach-ai-run-{run_id}", daemon=True).start()


def _record_skipped(pools: Pools, trigger: str, triggered_by: str, scope: dict, reason: str) -> None:
    """自動觸發時無法執行（例如 LLM 不可用）：留下一筆失敗紀錄，管理員才看得到原因。"""
    with pools.write.connection() as conn:
        conn.execute(
            "INSERT INTO coach_ai_run (trigger, triggered_by, scope, tier, status, error, finished_at) VALUES (%s,%s,%s::jsonb,%s,'failed',%s, now())",
            (trigger, triggered_by, json.dumps(scope), get_tier(pools), reason[:300]))


def expand_team(pools: Pools, team_id: int, today: date | None = None) -> list[int]:
    """團隊目前成員（有效期間涵蓋今天）。團隊不存在拋 batch.NotFound。"""
    today = today or date.today()
    with pools.write.connection() as conn:
        if conn.execute("SELECT 1 FROM coach_team WHERE id = %s", (team_id,)).fetchone() is None:
            raise batch.NotFound("找不到此團隊")
        rows = conn.execute(
            "SELECT DISTINCT m.user_id FROM coach_team_member m JOIN app_user u ON u.id = m.user_id "
            "WHERE m.team_id = %s AND m.valid_from <= %s AND (m.valid_to IS NULL OR m.valid_to > %s) AND u.is_active ORDER BY m.user_id",
            (team_id, today, today)).fetchall()
    return [r[0] for r in rows]


def trigger_manual(pools: Pools, settings: Settings, admin_account: str, *, mode: str, user_ids: list[int] | None = None, team_id: int | None = None) -> dict:
    """管理員手動觸發。mode：all（全員）或 selected（指定使用者或團隊，二擇一）。回傳剛建立的 run（背景執行）。"""
    if mode == "all":
        ids, scope, trig = all_user_ids(pools), {"all": True}, "manual_all"
    elif mode == "selected":
        if bool(user_ids) == (team_id is not None):
            raise ValueError("請指定使用者或團隊其中之一")
        if team_id is not None:
            ids, scope = expand_team(pools, team_id), {"teamId": team_id}
        else:
            ids = sorted(set(user_ids or []))
            with pools.write.connection() as conn:
                found = {r[0] for r in conn.execute("SELECT id FROM app_user WHERE id = ANY(%s)", (ids,)).fetchall()}
            if found != set(ids):
                raise batch.NotFound("指定的使用者不存在")
            scope = {"userIds": ids}
        trig = "manual_selected"
    else:
        raise ValueError("mode 必須是 all 或 selected")
    if not ids:
        raise ValueError("沒有可分析的對象")
    run_id = create_run(pools, trigger=trig, triggered_by=admin_account, scope=scope, total=len(ids))
    _spawn(pools, settings, run_id, ids)
    return get_run(pools, run_id)


def _start_auto(pools: Pools, settings: Settings, trigger: str) -> int | None:
    ids = all_user_ids(pools)
    scope = {"all": True}
    if not ids:
        return None
    try:
        run_id = create_run(pools, trigger=trigger, triggered_by="system", scope=scope, total=len(ids))
    except batch.RunInProgress:
        return None
    except LLMUnavailable as e:
        log.warning("auto ai analysis (%s) skipped: %s", trigger, e)
        _record_skipped(pools, trigger, "system", scope, str(e))
        return None
    _spawn(pools, settings, run_id, ids)
    return run_id


def after_scheduled_batch(pools: Pools, settings: Settings, batch_run: dict) -> int | None:
    """每日排程批次成功後：若『隨每日批次自動執行』開啟就接著分析。批次失敗不觸發；分析失敗不影響批次。"""
    if batch_run.get("trigger") != "schedule" or batch_run.get("status") != "succeeded":
        return None
    try:
        if not get_settings(pools)["withBatch"]:
            return None
        return _start_auto(pools, settings, "with_batch")
    except Exception:  # noqa: BLE001  任何錯誤都不可影響批次本身
        log.exception("ai analysis after batch failed to start")
        return None


def ai_analysis_tick(pools: Pools, settings: Settings, now: datetime | None = None) -> int | None:
    """獨立排程檢查一次：到了時間、今天尚未成功／執行過、最新批次已成功、且沒有批次執行中，才執行。回傳 run id（未執行則 None）。"""
    now = now or datetime.now(timezone.utc)
    cfg = get_settings(pools)["independent"]
    if not cfg["enabled"]:
        return None
    tz = ZoneInfo(settings.default_timezone)
    local = now.astimezone(tz)
    if local.hour < int(cfg["hour"]):
        return None
    if batch.latest_succeeded_run_id(pools) is None:
        return None  # 還沒有任何成功批次：沒有可分析的內容
    day_start = datetime(local.year, local.month, local.day, tzinfo=tz).astimezone(timezone.utc)
    with pools.write.connection() as conn:
        if conn.execute("SELECT 1 FROM coach_run WHERE status = 'running'").fetchone():
            return None  # 批次還在跑：等它結束後（下一輪）再分析，確保用到新結果
        rows = dict_exec(conn, "SELECT status, started_at FROM coach_ai_run WHERE trigger = 'independent' AND started_at >= %s ORDER BY started_at DESC", (day_start,)).fetchall()
    if any(r["status"] in ("running", "succeeded", "partial") for r in rows):
        return None
    if rows and rows[0]["started_at"] > now - timedelta(minutes=RETRY_MINUTES):
        return None  # 今天失敗過：隔一段時間再重試，避免每分鐘重跑
    return _start_auto(pools, settings, "independent")
