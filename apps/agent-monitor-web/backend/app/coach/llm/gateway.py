"""LLM 閘道：決定能不能呼叫、查快取、呼叫、驗證輸出、寫稽核。

一律回傳『驗證通過的結構化結果』或 None（不可用／失敗／輸出不合格）。呼叫端必須能在 None 時退回規則（D22）。
快取鍵含 prompt 版本與模型，所以換提示或換模型不會誤用舊結果；同輸入重跑直接取快取（可重現、不重複花費）。
稽核只存雜湊與結構化輸出，**不存輸入內容**。
"""
from __future__ import annotations

import hashlib
import json
import re
import time
from collections import Counter
from typing import Callable

from ...db import Pools, dict_exec
from .client import LLMClient, LLMError, OpenAICompatClient
from .config import LLMConfig, load_config

Validator = Callable[[dict], dict]


def make_client(tier: str, cfg: dict) -> LLMClient:
    """預設用戶端工廠（測試以 monkeypatch 或建構參數替換）。"""
    return OpenAICompatClient(cfg["base_url"], cfg["model"], cfg.get("api_key_env", ""), int(cfg.get("timeout_s", 60)))


_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def repair_inner_quotes(t: str) -> str:
    """修復 LLM 常見的 JSON 瑕疵：字串值內出現未跳脫的半形雙引號（例如 他說"很好"）。

    做法：在字串內遇到 " 時，看它後面第一個非空白字元——若是 , } ] : 就視為字串結尾，否則視為內文的引號並補上跳脫。
    只動引號，不改任何其他內容；修復後仍須通過 json.loads 與各用途的驗證器。
    """
    out: list[str] = []
    in_str = False
    esc = False
    n = len(t)
    for i, ch in enumerate(t):
        if not in_str:
            out.append(ch)
            if ch == '"':
                in_str = True
            continue
        if esc:
            out.append(ch)
            esc = False
        elif ch == "\\":
            out.append(ch)
            esc = True
        elif ch == '"':
            j = i + 1
            while j < n and t[j] in " \t\r\n":
                j += 1
            if j >= n or t[j] in ",}]:":
                out.append(ch)
                in_str = False
            else:
                out.append('\\"')
        else:
            out.append(ch)
    return "".join(out)


def parse_json_object(text: str) -> dict:
    t = _FENCE.sub("", (text or "").strip())
    # 部分模型會在 JSON 前後加說明文字：取第一個 { 到最後一個 }
    i, j = t.find("{"), t.rfind("}")
    candidates = [t] + ([t[i : j + 1]] if 0 <= i < j and (i > 0 or j < len(t) - 1) else [])
    first_err: ValueError | None = None
    obj = None
    for cand in candidates:
        for attempt in (cand, repair_inner_quotes(cand)):
            try:
                obj = json.loads(attempt)
                break
            except ValueError as e:
                first_err = first_err or e
        if obj is not None:
            break
    if obj is None:
        if i < 0 or j <= i:
            raise ValueError("輸出不是 JSON")
        raise first_err or ValueError("輸出不是 JSON")
    if not isinstance(obj, dict):
        raise ValueError("輸出必須是 JSON 物件")
    return obj


def input_hash(purpose: str, prompt_version: str, model: str, system: str, user: str) -> str:
    h = hashlib.sha256()
    for part in (purpose, prompt_version, model, system, user):
        h.update(part.encode("utf-8"))
        h.update(b"\x00")
    return h.hexdigest()


class Gateway:
    def __init__(self, pools: Pools, *, run_id: int | None = None, client_factory: Callable[[str, dict], LLMClient] | None = None,
                 config: LLMConfig | None = None):
        self.pools = pools
        self.run_id = run_id
        self._factory = client_factory
        self.config = config or load_config(pools)
        self.stats: Counter = Counter()
        #: 最近一次失敗（連線錯誤或輸出不合格）的簡短原因；不含輸入內容。供呼叫端在失敗紀錄中說明原因。
        self.last_error: str | None = None

    def available(self, purpose: str) -> bool:
        return self.config.usable_tier(purpose) is not None

    def _client(self, tier: str, cfg: dict) -> LLMClient:
        return (self._factory or make_client)(tier, cfg)

    def call_json(self, purpose: str, prompt_version: str, system: str, user: str, validate: Validator, *, min_max_tokens: int | None = None) -> tuple[dict, int] | None:
        """回傳 (驗證後的輸出, coach_llm_call.id)；不可用或失敗回 None。

        min_max_tokens：此用途所需的輸出 token 下限；實際使用 max(層級設定, 下限)，避免長輸出被截斷。
        """
        usable = self.config.usable_tier(purpose)
        if usable is None:
            self.stats["unavailable"] += 1
            return None
        tier, cfg = usable
        model = cfg["model"]
        h = input_hash(purpose, prompt_version, model, system, user)

        with self.pools.write.connection() as conn:
            row = dict_exec(
                conn,
                "SELECT id, output FROM coach_llm_call WHERE purpose = %s AND prompt_version = %s AND model = %s AND input_hash = %s AND status = 'ok'",
                (purpose, prompt_version, model, h),
            ).fetchone()
        if row:
            self.stats["cache_hits"] += 1
            return row["output"], row["id"]

        t0 = time.perf_counter()
        client = self._client(tier, cfg)
        result = None
        err = None
        for attempt in (1, 2):  # 暫時性錯誤重試一次
            try:
                max_tokens = max(int(cfg.get("max_tokens", 700)), int(min_max_tokens or 0))
                result = client.complete(system, user, max_tokens=max_tokens)
                err = None
                break
            except LLMError as e:
                err = str(e)
        latency = int((time.perf_counter() - t0) * 1000)
        if result is None:
            self.stats["errors"] += 1
            self.last_error = err
            self._record(purpose, tier, client, prompt_version, h, "error", None, err, None, None, latency)
            return None
        self.stats["calls"] += 1
        self.stats["tokens_in"] += result.tokens_in or 0
        self.stats["tokens_out"] += result.tokens_out or 0
        try:
            out = validate(parse_json_object(result.text))
        except (ValueError, KeyError, TypeError) as e:
            msg = f"輸出不合格：{e}"
            if result.tokens_out is not None and result.tokens_out >= max_tokens:
                msg += f"（輸出已達上限 {max_tokens} tokens，疑似被截斷；思考型模型的思考過程也會計入）"
            self.stats["invalid"] += 1
            self.last_error = msg[:300]
            self._record(purpose, tier, client, prompt_version, h, "invalid", None, msg[:300], result.tokens_in, result.tokens_out, latency)
            return None
        call_id = self._record(purpose, tier, client, prompt_version, h, "ok", out, None, result.tokens_in, result.tokens_out, latency)
        return out, call_id

    def _record(self, purpose, tier, client, prompt_version, h, status, output, error, tin, tout, latency) -> int:
        with self.pools.write.connection() as conn:
            row = conn.execute(
                "INSERT INTO coach_llm_call (run_id, purpose, tier, provider, model, prompt_version, input_hash, status, output, error, "
                "tokens_in, tokens_out, latency_ms) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s,%s) "
                "ON CONFLICT (purpose, prompt_version, model, input_hash) WHERE status = 'ok' DO UPDATE SET purpose = excluded.purpose "
                "RETURNING id",
                (self.run_id, purpose, tier, client.provider, client.model, prompt_version, h, status,
                 json.dumps(output, ensure_ascii=False) if output is not None else None, error, tin, tout, latency),
            ).fetchone()
        return row[0]
