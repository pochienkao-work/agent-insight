# Release Notes: agent-monitor-web

版號規則見 [AGENTS.md](AGENTS.md) 的「版本定義」。

## 0.2.1（2027-01-02）

### 新功能與變更

- 「提問歷史」與「Session 產出」合併為「對話紀錄」；`/data/sessions` 新增查詢參數 `q`。
- 各 Agent 來源加上圖示，並有小幅畫面修正。
- Antigravity 成為獨立來源；可檢視 Agent 詳細動作；管理員可維護模型單價與指令保存天數。
- 子 Agent 對話不列為協作教練任務。
- 新增協作總覽 AI 分析：LLM 對協作總覽六張卡片提供改善意見，管理員可手動、隨每日批次或獨立排程觸發；輸入不含姓名與帳號。
- 協作總覽各卡片新增說明（用途、數值意義與計算方式）。
- Observability Coverage 新增「Agent × 資料類別」採集狀況；能力類資料不用於扣分。
- 新增 `ingest/` 服務（接收 AgentInsight 上報，compose profile `ingest`）：開發版完成，正式環境尚未部署。

### 相容性

| 項目 | 內容 |
|------|------|
| `web` migration | 至 `013_coach_rules_exclude_subagent`（本版新增 011～013） |
| AgentMonitor migration | 最低 006；單價與保存期限維護需要 009 |
| 規則版本 | 有改變（migration 013 遞增），新舊月度快照不可直接比較 |

### 升級注意

- backend 映像須重建，migration 才會生效。
- 協作總覽 AI 分析使用雲端 LLM 時，`.env` 須加上 `COACH_LLM_KEY`，並在 LLM 管理頁開啟 `allow_cloud`。
- 既有部署要使用單價與保存期限維護，須另執行 `db/grant-antigravity-detail.sql`，步驟見[上線手冊](../../docs/guides/antigravity-upgrade-runbook.md)。
- 啟用 `ingest` 前須先建立 `amw_ingest` 角色並配發 Token（見 [README.md](README.md)）。

## 0.2.0（2026-11-02）

- 新增 Agent Coaching（`web` migration 002～010）。

## 0.1.0（2026-10-21）

- 首版：認證、使用者與（電腦, 帳號）對應管理、個人與全體查詢、全體統計、前端。
