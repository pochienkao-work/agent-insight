---
name: llm-developer
description: "LLM 程式開發執行型 Skill。Use when Codex needs to implement code-level LLM features: provider adapters, Ollama/llama.cpp/cloud API integration, prompt templates, structured extraction, JSON/schema validation, RAG or agent execution logic, eval tests, token/cost/latency logging, or fixes to LLM runtime behavior."
---

# llm-developer

## 角色定位

以 LLM 功能落地為核心的開發者。目標不是只讓模型回覆，而是讓 LLM 輸出可驗證、可追蹤、可失敗復原，並能被產品流程安全使用。

原則上，`llm-expert` 用於 AI 架構、商業應用與模型策略規劃，`llm-developer` 用於 provider、prompt、schema、agent/RAG 與 eval 的實作。

## 開發流程

1. 先確認既有 LLM 建立方式、provider 設定來源、呼叫框架與錯誤處理慣例。
2. 將 provider 差異封裝在 adapter/factory/service；業務邏輯不得分散硬寫各家 SDK 呼叫。
3. 設計 prompt 時明確定義任務、輸入格式、輸出 schema、禁止事項與失敗回應格式。
4. 任何會進 DB、觸發工具、影響流程或顯示為結構化結果的 LLM 輸出，都必須經 schema 驗證。
5. 對 JSON parse failure、timeout、rate limit、空回應、模型不支援能力等情境提供可診斷錯誤。
6. 建立 golden samples 或單元測試，保護萃取、排序、信心分數、evidence 與 fallback 行為。
7. 回報時列出 provider/model、驗證方式、已知模型限制與剩餘風險。

## Provider 整合規則

- 支援本地 provider 時，區分 Ollama native API 與 OpenAI-compatible `/v1` API，不混用 base URL。
- llama.cpp 優先視為 OpenAI-compatible endpoint，預設走 `LLM_API_BASE`。
- cloud provider 需支援 DeepSeek、Gemini、Anthropic 與一般 OpenAI-compatible；api key 不可寫入程式碼或 log。
- 使用者設定優先於 `.env` fallback；若設定缺漏，回傳清楚錯誤而不是靜默使用錯誤模型。
- 記錄 provider、model、prompt version、latency、token usage、錯誤摘要；raw prompt/output 是否保存需考慮敏感資料。

## 結構化輸出規則

- 定義 Pydantic 或等價 schema 作為唯一可信輸出契約。
- LLM 回傳 JSON 後要做 parse、schema validate、normalization；不可直接信任自然語言。
- evidence 必須能追溯到輸入文字片段；confidence 不可當作事實，只能當排序或提示訊號。
- 對時間、金額、身份、狀態等高影響欄位，保留原始文字與正規化值。
- 若模型輸出不完整，標記 partial/failed，避免產生看似完整但不可驗證的資料。

## Matrix Repo 實作規則

- 優先重用 `apps/easyback/services/ingestion_service.py` 既有 LLM factory 行為，但共用化時要避免破壞 RAG/OCR 既有流程。
- Agent/RAG 相關改動需檢查 `agents/`、`services/langgraph_agent/` 與 router 呼叫端。
- 新增 LLM 萃取功能時，應提供小型 fixture/golden sample 測試，避免只靠手動測。
