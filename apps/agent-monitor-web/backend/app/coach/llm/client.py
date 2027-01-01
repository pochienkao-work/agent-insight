"""LLM 用戶端。只用標準函式庫（urllib），不新增執行期相依套件。"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Protocol


class LLMError(RuntimeError):
    """呼叫失敗（連線、逾時、HTTP 錯誤、回應格式不符）。訊息不得含金鑰或輸入內容。"""


@dataclass
class LLMResult:
    text: str
    tokens_in: int | None = None
    tokens_out: int | None = None


class LLMClient(Protocol):
    provider: str
    model: str

    def complete(self, system: str, user: str, *, max_tokens: int) -> LLMResult: ...


class OpenAICompatClient:
    """POST {base_url}/chat/completions（溫度固定 0，要求 JSON 輸出）。"""

    provider = "openai-compat"

    def __init__(self, base_url: str, model: str, api_key_env: str = "", timeout_s: int = 60):
        if not base_url.lower().startswith(("http://", "https://")):
            raise LLMError("base_url 必須是 http:// 或 https://")
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.api_key_env = api_key_env
        self.timeout_s = timeout_s

    def _key(self) -> str:
        return os.environ.get(self.api_key_env, "") if self.api_key_env else ""

    def complete(self, system: str, user: str, *, max_tokens: int) -> LLMResult:
        body = {
            "model": self.model,
            "temperature": 0,
            "max_tokens": max_tokens,
            "response_format": {"type": "json_object"},
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        }
        headers = {"Content-Type": "application/json"}
        key = self._key()
        if key:
            headers["Authorization"] = f"Bearer {key}"
        req = urllib.request.Request(f"{self.base_url}/chat/completions", data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:  # noqa: S310 — base_url 由管理員設定並檢查 scheme
                payload = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise LLMError(f"HTTP {e.code}") from None  # 不帶回應內文，避免洩漏
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise LLMError(f"連線失敗：{type(e).__name__}") from None
        except ValueError:
            raise LLMError("回應不是有效的 JSON") from None
        try:
            text = payload["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError):
            raise LLMError("回應格式不符（缺少 choices[0].message.content）") from None
        usage = payload.get("usage") or {}
        return LLMResult(text=text or "", tokens_in=usage.get("prompt_tokens"), tokens_out=usage.get("completion_tokens"))
