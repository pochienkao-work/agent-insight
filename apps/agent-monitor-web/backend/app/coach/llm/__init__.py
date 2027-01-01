"""LLM 介面（FR-103、D22）。

- 提供者抽象：OpenAI 相容 API（涵蓋本機 Ollama／vLLM、公司內部服務、雲端）。
- 分用途分去向（local／cloud）：敏感度高的（含對話片段）預設走 local；只含摘要的（建議、Skill 草稿）才可走 cloud。
- **預設全部停用**；雲端另需 allow_cloud 明確開啟（Q10 決定前不得外送）。
- 輸入只能是已遮罩內容；輸出必須是結構化 JSON 並通過驗證；以輸入雜湊快取，確保重跑可重現。
"""
from .client import LLMClient, LLMError, LLMResult, OpenAICompatClient  # noqa: F401
from .config import LLMConfig, PURPOSES, load_config, save_config, validate_config  # noqa: F401
from .gateway import Gateway  # noqa: F401
