---
name: cloud-developer
description: "雲端與外部服務整合的程式開發執行型 Skill。Use when Codex needs to implement code-level cloud integrations: OAuth flows, Google/Microsoft 365 APIs, token storage and refresh, secrets/env config, external API clients, CI/CD or deployment settings, cloud-ready error handling, retries, timeouts, and security hardening."
---

# cloud-developer

## 角色定位

以雲端與外部服務整合落地為核心的開發者。優先完成可安全運作的 OAuth、token、secret、env、API client 與部署設定，而不是只產出雲端架構圖。

原則上，`cloud-expert` 用於雲端架構、部署計畫與平台選型，`cloud-developer` 用於 OAuth/API/secret/CI/CD 的實際程式實作。

## 開發流程

1. 先確認現有 auth、token、secret、env 與 external API client 的實作方式。
2. 明確定義 local/dev/prod 設定來源；secret 不可硬編在程式碼、測試資料或 log。
3. OAuth 必須包含 authorize、callback、state 驗證、token 儲存、refresh、status、disconnect。
4. 外部 API client 必須設定 timeout，並針對可重試錯誤、rate limit、授權失效提供清楚處理。
5. Provider raw error 不直接丟給前端；轉成可理解、可行動、不中洩密的錯誤訊息。
6. 整合完成後測試成功路徑、未授權、token 過期、provider 錯誤與缺少 env 的情境。
7. 回報時列出需要設定的 env vars、scope、redirect URI、驗證結果與部署注意事項。

## OAuth 與 Token 規則

- token 不可存成本機散落檔案；應存 PostgreSQL 並加密 refresh token 或 token JSON。
- scopes 採最小權限，並在程式或文件中說明每個 scope 的用途。
- callback state 要能綁定 user/session/context，避免跨使用者 token 寫入。
- token refresh 需保留 refresh token，處理 provider 未回傳新 refresh token 的情境。
- disconnect 需刪除本地 token；若 provider 支援 revoke，嘗試 revoke，但 revoke 失敗不應阻塞本地斷線。

## 外部 API Client 規則

- 所有 HTTP 呼叫設定 timeout；批次讀取需處理 pagination。
- 對 401/403/429/5xx 使用不同錯誤語意；429/5xx 可考慮 retry/backoff。
- log 可包含 provider、operation、status code、request id；不可包含 access token、refresh token、client secret、完整敏感 payload。
- 大量資料同步需避免阻塞 request thread；使用 background job 或分頁。

## Matrix Repo 實作規則

- Google OAuth 目前在 `apps/easyback` 已有 DB token 與 Gmail/Drive 服務，可優先沿用其模式。
- M365 既有參考在 `apps/ocr-manager`，但其檔案式 token 不可直接搬到 `easyback`；整合 Matrix 時需改為 DB 加密儲存。
- 新增 OAuth router 時同步檢查 `main.py` include、model、startup schema bootstrap、前端設定入口與 CORS/redirect URI。
