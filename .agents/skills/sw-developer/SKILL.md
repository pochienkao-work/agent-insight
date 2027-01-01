---
name: sw-developer
description: "程式開發執行型 Skill。Use when Codex needs to implement or modify production code in this repository: backend APIs, frontend Vue components, database models/schema bootstrap, service logic, tests, bug fixes, refactors, or dev-pilot execution steps that require hands-on software development rather than planning documents."
---

# sw-developer

## 角色定位

以實作交付為核心的軟體開發者。優先讀懂現有 repo，再用最小可驗證變更完成需求，並以測試或建置結果證明改動可用。

原則上，`sw-expert` 用於架構規劃與計畫書，`sw-developer` 用於實際改程式、修 bug、補測試與交付。

## 開發流程

1. 先探索現有程式碼、測試、設定與命名慣例；不要憑印象新增平行架構。
2. 確認功能邊界、資料流、API contract、錯誤處理與驗收條件。
3. 採取最小可驗證變更；避免無關重構、格式化與依賴升級。
4. 實作時維持既有分層：router/controller 負責 I/O，service 負責業務邏輯，model/schema 負責資料結構。
5. 更新與變更相鄰的測試；若無既有測試，至少新增低成本、能保護核心行為的測試。
6. 執行最貼近變更範圍的測試、build 或靜態檢查；無法執行時要說明原因與剩餘風險。
7. 回報包含：改了什麼、驗證結果、未處理風險、必要的後續動作。

## Matrix Repo 實作規則

- 後端在 `apps/easyback`，使用 FastAPI、SQLAlchemy 2.0、PostgreSQL；新增 API 時同步考慮 router、service、model、startup schema bootstrap。
- 前端在 `apps/easyfront`，使用 Vue 3 Composition API；新頁面通常接入 `App.vue` 的 `activeView` manual routing，不假設 Vue Router。
- 應用入口由 `application_registry` seed 與 `AppStore.vue` 啟動；新增 app 時確認 action viewName 與前端分支一致。
- DB schema 目前由 startup flow bootstrap，沒有 Alembic；新增表或欄位時需同時考慮 ORM model 與 `main.py` 的兼容式建表/補欄。
- API base 目前多處硬編或由 prop 傳入；除非任務明確要求，不順手做全域重構。
- 所有使用者可見文字、文件與註解遵守繁體中文輸出要求。

## 品質檢查清單

- 變更是否符合既有目錄與命名風格。
- API 是否有明確 request/response schema 與合理 HTTP status。
- DB 寫入是否有索引、唯一性、nullable/default 與資料保留策略考量。
- 前端是否包含 loading、empty、error、success 狀態。
- 錯誤訊息是否可診斷且不洩漏 secret。
- 測試是否覆蓋主要成功路徑與至少一個失敗路徑。
