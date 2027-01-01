# Agent Coaching Platform Development Plan

這個開發計畫, 是從現有的Agent Monitor 平台升級為 Agent Coaching Plaform的開發計畫, 主要規範新平台預計達到的目標.

# 1. Executive Summary
## 使用者行為總覽

### 1.1 AI Collaboration Overview

模擬分析結果：

| 分析項目 | 評估分數 |
|---|---:|
| Thinking Capability | 85 |
| Problem Solving | 88 |
| Working Efficiency | 76 |
| Agent Collaboration | 82 |
| Tool Utilization | 79 |
| Result Verification | 68 |
| Context Management | 84 |
| **Overall Score** | **80** |

### 1.2 使用者主要特徵

MOK 的 AI 使用模式呈現以下特徵：

1. 擅長透過多輪對話探索問題。
2. 能夠提供相對完整的背景資訊。
3. 習慣比較不同技術方案，再做選擇。
4. 能夠利用不同 Agent 處理不同類型工作。
5. 對 AI 產出有一定程度的修正及追問。
6. 在任務完成後，驗證及測試行為仍有改善空間。

### 1.3 最重要的改善建議

| 優先級 | 改善項目 | 建議 |
|---|---|---|
| High | Task Planning | 執行大型任務前先建立計畫 |
| High | Result Verification | 增加測試與驗證流程 |
| Medium | Agent Delegation | 增加 Agent 間的工作分派 |
| Medium | Skill Utilization | 提高適用 Skill 的使用率 |
| Low | Cost Optimization | 優化模型選擇與成本 |

---

# 2. Thinking Pattern
## 思考模式分析

本章不是試圖判斷使用者腦中的真實思考，而是從互動紀錄觀察問題定義、資訊探索、問題拆解及決策行為。

### 2.1 Thinking Dimensions

| 分析維度 | 分數 | 模擬觀察 |
|---|---:|---|
| Problem Definition | 90 | 能清楚描述問題 |
| Context Building | 88 | 背景資訊提供完整 |
| Problem Decomposition | 82 | 具備問題拆解能力 |
| Exploration | 92 | 喜歡探索不同方案 |
| Logical Progression | 85 | 對話推進有一定邏輯 |
| Critical Thinking | 80 | 會挑戰 AI 的答案 |
| Decision Making | 76 | 決策過程較長 |
| Requirement Refinement | 88 | 能逐步修正需求 |

### 2.2 思考行為分析

**Observation A：探索型思考**

使用者傾向先了解問題，再要求 AI 提供不同解決方案。

例如：
- 要求比較不同技術架構。
- 要求分析各種方案的優缺點。
- 進一步要求具體實作方式。

判斷：具有較強的探索及資訊整合傾向。

**Observation B：需求逐步收斂**

使用者通常不是一次就定義所有需求，而是透過多輪對話逐步完善。

優點：能發現初始需求中尚未考慮的問題。

風險：可能增加對話輪數及任務執行成本。

**Observation C：決策效率仍有改善空間**

當有多種技術選項時，可能花較多時間比較。

建議：增加 Decision Matrix，先定義評估標準，再進行方案選擇。

---

# 3. Working Pattern
## 工作模式分析

這個章節關注使用者如何真正完成工作。

### 3.1 Working Dimensions

| 分析維度 | 分數 |
|---|---:|
| Task Planning | 72 |
| Task Decomposition | 84 |
| Execution Management | 78 |
| Iteration Management | 80 |
| Tool Utilization | 79 |
| Result Verification | 68 |
| Completion Management | 75 |
| Rework Management | 73 |

### 3.2 工作模式分類

模擬結果：

**Explorer → Planner → Executor → Reviewer**

使用者傾向先探索，再規劃，然後執行。

但 Reviewer 階段的行為相對不足。

### 3.3 工作效率分析

建議 Agent Monitor 未來追蹤：

| 指標 | 定義 |
|---|---|
| Task Completion Rate | 任務完成率 |
| First-pass Success Rate | 首次執行成功率 |
| Rework Rate | 返工比例 |
| Average Iterations | 平均任務互動輪數 |
| Verification Rate | 有驗證證據的任務比例 |
| Task Duration | 任務執行時間 |

這些指標需要透過 Session、Tool Calling 及任務完成事件判斷，不能單靠 Prompt 數量推算。

---

# 4. Agent Collaboration
## AI Agent 協作能力

### 4.1 Agent Usage

模擬使用分布：

| Agent | Sessions | 使用比例 |
|---|---:|---:|
| Codex | 40 | 46.5% |
| Claude Code | 30 | 34.9% |
| Gemini | 16 | 18.6% |
| Total | 86 | 100% |

### 4.2 Agent 使用策略

分析重點：

- 是否依據任務類型選擇 Agent？
- 是否依據模型能力選擇模型？
- 是否在不同 Agent 間轉移工作？
- 是否重複要求不同 Agent 完成相同任務？
- 是否善用 Agent 的工具及執行能力？

### 4.3 Skill Utilization

| Skill 類型 | 使用次數 |
|---|---:|
| Coding | 35 |
| Research | 28 |
| Debugging | 24 |
| Planning | 18 |
| Documentation | 15 |
| Testing | 12 |

這裡必須區分 Skill 安裝、Skill 被提及及 Skill 真正被呼叫，不能將三者混為一談。

Skill 的推薦、個人 Roadmap 與 `SKILL.md` 草稿產生屬 **Skill Intelligence**（見第 12 章）。

### 4.4 Agent Collaboration Assessment

模擬評估：

MOK 已具備跨 Agent 使用能力，但尚未形成成熟的多 Agent 分工機制。

改善方向：

- Planner 負責任務拆解。
- Executor 負責任務執行。
- Reviewer 負責品質驗證。
- Evaluator 負責結果評估。

---

# 5. User Behavior Profile
## 使用者行為輪廓

依據前述模擬行為，建立使用者 Profile。

| 行為類型 | 傾向 |
|---|---|
| Explorer | 高 |
| Problem Solver | 高 |
| Planner | 中高 |
| Executor | 中高 |
| Reviewer | 中 |
| Experimenter | 高 |
| Orchestrator | 中 |

### MOK 的模擬行為定位

**Explorer + Problem Solver + Experimenter**

主要特徵：

- 喜歡探索技術可能性。
- 擅長透過 AI 解決複雜問題。
- 樂於嘗試不同 Agent 及工具。
- 尚有提升任務規劃及結果驗證的空間。

---

# 6. AI Improvement Coach
## AI 使用改善教練

這是整份報告最重要的部分。

不只是告訴使用者分數，而是提供實際改善方法。

| 改善項目 | 目前觀察 | 建議 |
|---|---|---|
| Task Planning | 規劃不足 | 引入 Planner |
| Problem Decomposition | 部分任務拆解不足 | 使用 Task Breakdown |
| Agent Selection | Agent 選擇較依賴習慣 | 建立 Model Router |
| Skill Utilization | 部分適用 Skill 未使用 | 建立 Skill Recommendation |
| Verification | 驗證行為不足 | 引入 QA Agent |
| Cost Efficiency | 模型使用未充分分級 | 建立 Adaptive Model Routing |

### 個人改善計畫

**第一階段：改善任務規劃**

每次處理大型任務前，先要求 Agent 產生：
- 任務目標
- 子任務
- 執行順序
- 預期產出
- 驗收標準

**第二階段：改善執行品質**

增加：
- Code Review
- Unit Test
- Integration Test
- Result Verification

**第三階段：建立 Agent 協作**

讓不同 Agent 承擔不同工作，而非單純增加 Agent 使用數量。

---

# 7. Behavior Evidence
## 行為證據與可信度

這一章是整個產品的核心技術基礎。

所有分析結果都必須有資料支持。

| 分析結論 | 需要的證據 | 信心 |
|---|---|---|
| 善於定義問題 | Prompt 結構及內容 | 高 |
| 善於拆解任務 | Task Plan、子任務紀錄 | 高 |
| 經常修改需求 | 多輪 Prompt 比較 | 高 |
| 善於使用 Skill | Skill Invocation | 高 |
| 善於使用 Tool | Tool Call / Result | 高 |
| 重視品質驗證 | Test / Review Events | 高 |

每個結論都應保留：

```json
{
  "user_id": "MOK-001",
  "agent": "Codex",
  "session_id": "session-001",
  "turn_id": "turn-015",
  "evidence_type": "tool_call",
  "behavior": "result_verification",
  "observation": "使用者要求執行測試",
  "confidence": 0.92
}
```

以上為模擬結構。

**偵測方式（實作補充）**：每個 behavior 設定 `detection_mode`——A 層 `rule`（欄位即事實，如 Skill 呼叫、sidechain、模型選擇）、B 層 `rule_then_llm`（規則篩候選、LLM 確認，如結果驗證、任務規劃、拆解、需求修正）、C 層 `llm`（如問題定義、背景建立、批判思考、決策）。證據另記錄 `detector`（rule／rule+llm／llm）。LLM 失效或未設定時退回規則，並計入 Coverage 缺口。

**重要：資料沒有記錄，不代表使用者沒有做。**

因此每份報告還需要一個 Observability Coverage 指標，避免因為 Codex 和 Claude Code 的資料完整度不同而造成不公平評分。

---

# 8. Behavior Evolution
## 行為成長與演進

這一章原建議第二期開發；已於 agent-coach-20261102 計畫（step-011）一併實作月度快照與成長趨勢，需累積 ≥2 個月快照才有趨勢可看（見第 12 章）。

透過每月資料比較，觀察使用者的 AI 協作能力是否提升。

| 指標 | Month 1 | Month 2 | Month 3 |
|---|---:|---:|---:|
| Thinking | 75 | 80 | 85 |
| Planning | 60 | 68 | 78 |
| Execution | 70 | 75 | 82 |
| Verification | 50 | 60 | 72 |
| Collaboration | 65 | 75 | 82 |

以上數據均為模擬。

未來可以回答：

- 使用者是否越來越懂得使用 Agent？
- 是否逐漸建立標準工作流程？
- 是否減少不必要的返工？
- 是否更懂得利用 Skill？
- 是否能有效運用多 Agent？

---

# 9. Final Assessment
## AI 協作成熟度評估

建議採用五個成熟度等級。

| 等級 | 名稱 | 定義 |
|---|---|---|
| L1 | Basic User | 基礎 AI 問答 |
| L2 | Effective User | 能利用 AI 完成工作 |
| L3 | Advanced User | 能規劃及管理 Agent 任務 |
| L4 | AI Orchestrator | 能運用 Skills、Tools、多 Agent |
| L5 | AI Native Professional | 能重新設計 AI Native 工作流程 |

### MOK 模擬評估

**L3 — Advanced User**

主要原因：

- 具備良好的問題探索能力。
- 能夠利用多種 Agent。
- 具有一定程度的任務拆解能力。
- 尚未充分建立系統化的 Agent 工作流程。
- 驗證與品質管理仍有改善空間。

這是依照模擬分數產生的示範結果，不是真實評級。

---

# 10. 管理者 Dashboard

我建議最後將這份報告整合成一個 Dashboard。

應包含：

| Dashboard 區塊 | 顯示內容 |
|---|---|
| AI Collaboration Score | 整體協作成熟度 |
| Thinking Pattern | 思考行為分析 |
| Working Pattern | 工作模式 |
| Agent Collaboration | Agent / Skill / Tool |
| AI Improvement Coach | 改善建議 |
| Behavior Evolution | 成長趨勢 |
| Evidence Explorer | 原始證據追溯 |
| Observability Coverage | 資料完整度 |

另外，應提供三種報告：

1. Individual Report：個人行為分析。
2. Team Report：團隊 AI 協作能力分析。
3. Organization Report：企業 AI 使用成熟度分析。

---

## 11. 我對 Agent Monitor 的產品建議

我認為這個產品真正的價值，不應只是監控 AI Agent 的使用量。

而應該建立三個層次：

| 層次 | 產品能力 | 回答的問題 |
|---|---|---|
| L1 | AI Usage Intelligence | 使用者用了多少 AI？ |
| L2 | AI Behavior Intelligence | 使用者如何運用 AI 工作？ |
| L3 | AI Capability Intelligence | 使用者是否越來越善於運用 AI？ |

最終希望做到：

**從 AI 使用監控，進化成企業 AI 人才與工作能力發展平台。**

---

### 設計原則建議

不要把 AI 使用次數、Token 數量、成本或 Skill 數量直接當成能力分數。

真正值得衡量的是：

- 能不能定義問題？
- 能不能拆解任務？
- 能不能善用 Agent？
- 能不能完成工作？
- 能不能驗證結果？
- 能不能持續改善？

這才是 Agent Monitor 與一般 AI Usage Dashboard 最大的差異。

---

# 12. 實作現況與範圍補充（2026-11-03）

本章記錄 `agent-coach-20261102` 開發計畫（2026-11-02 完成 execute，細節見 `.runtime/dev-pilot/agent-coach-20261102/summary.md`）實際落地的內容，以及與前述章節的差異。前述各章的分數、使用比例、MOK 範例與 L3 評級仍為**模擬／示範資料**。

## 12.1 已實作範圍

- 承載位置：`apps/agent-monitor-web`（FastAPI＋Vue）；未修改 `apps/agent-monitor`，未寫入 AgentMonitor（public）資料表。Coaching 資料表以 `coach_` 前綴建於 `web` schema（migration 002～010）。
- 資料可行性盤點與 Coverage、Skill 三態、身分合併與團隊、分析批次與排程、行為證據庫與 Evidence Explorer、效率指標與維度分數、行為輪廓與成熟度、Agent 策略、改善建議與三階段計畫與回饋、Dashboard 八大區塊與 Individual／Team／Organization 報告（含匯出）、月度快照與成長趨勢、MVP 指標量測。
- 新增 **Skill Intelligence**（原計畫未列）：Skill 推薦、Roadmap、草稿產生、掃描、審核、下載；不自動部署。
- 新增 **混合式行為偵測**（`detection_mode` A／B／C）與 LLM 介面（見第 7 章補充）。

## 12.2 與前述章節的差異

| 項目 | 原計畫 | 實作現況 |
|------|--------|----------|
| Behavior Evolution | 第二期 | 已實作月度快照與趨勢，待累積資料 |
| 報告匯出 | 未指定 | JSON／Markdown／列印版 HTML，不含 PDF／Word |
| 分數 | 依模擬分數 | 公式已實作，**全部標示 `uncalibrated`**，不得單獨作為考核依據 |
| 試行 | — | 未以真實使用者試行；提供 KPI 量測與人工審閱工具 |

## 12.3 待辦與限制

1. 補上 LLM 模型與預算（Q10：部署為「混合」，其餘待補），在「規則與 LLM」設定後重跑批次；目前 LLM 行為只以 stub／本機模擬驗證，Thinking／Working 相關行為與語意類建議顯示「資料不足」。
2. 以真實資料執行分析批次，並以「人工審閱」工具做語意抽樣，依結果調整規則、prompt 與偵測層級。
3. 累積多人、多月資料後校準分數；多 Agent／跨 Agent／團隊彙總尚缺真實驗證。
4. 合規：目前對象僅限內部、由管理員對應的使用者；擴大對象前須重新評估隱私與勞動合規。報告不得作為績效排名依據。
5. 尚未驗證：大資料量效能、行動版版面、月度快照排程於真實月份的行為。

## 12.4 資料缺口彌補（2026-11-05，plan `codex-gemini-coverage-20261104`）

起因：AgentMonitor 對 Codex、Gemini（Antigravity、Gemini CLI）蒐集到的資料比 Claude 少。本節記錄實際落地的範圍（超出原計畫，經使用者於 2026-11-04 確認 D1～D4 後實作），細節見 `.runtime/dev-pilot/codex-gemini-coverage-20261104/summary.md`。

| 項目 | 內容 |
|------|------|
| Coverage 資料類別分項 | Web 新增 `coach_data_coverage`（migration 011）：Agent × 資料類別（用量、回應文字、Tool Call、檔案路徑、Skill、測試／建置事件）。**完整度類**（用量、回應文字）偏低標「資料不足」；**能力類**（其餘）只回報「來源不支援／本期有觀察到／本期未觀察到」，**絕不標資料不足、不用來扣分** |
| 評分 | 未改動；`scoring.py` 不讀新表。資料沒有記錄，不代表使用者沒有做 |
| 補欄位 | Codex `apply_patch` 與 Antigravity `TargetFile` 寫入 `tool_call.file_path`；舊資料重新匯入時只補空值 |
| 測試／建置事件 | AgentMonitor migration 007：`tool_call.action_kind`（test／lint／build／commit）。**只存分類，不存指令全文，也不存執行結果**，因此無法判定是否通過；關鍵字啟發式，有誤判，只能作為證據之一 |
| 用量對帳 | `scripts/codex-reconcile.ts`：以 rollout 自身累計值檢查解析結果（本機 96 檔全數一致）。**與帳單／介面的外部對帳尚未完成** |
| 估算 | 沒有 token 紀錄的來源於 AgentMonitor 來源拆分表顯示「估算」（`chars_v1`，讀取時計算，不新增資料表）；是下限、誤差大、不併入任何合計、不估費用 |
| 缺口提示 | AgentMonitor 設定頁新增「資料來源缺口」：只讀取，不修改使用者設定 |

**未做（原計畫／決策 D4 有提及）**：Gemini telemetry 解析器——本機沒有任何 telemetry 輸出樣本，無法驗證，故只做缺口說明；Codex sqlite 與 notify 不採用（rollout 已足夠，sqlite 為他方內部格式）。

**部署注意**：AgentMonitor migration 007 需由管理者套用到共用資料庫；套用後尚未升級的 AgentMonitor 用戶端會因「資料庫版本較新」而降為唯讀。Web 的 migration 011 於後端啟動時自動套用（`AMW_AUTO_MIGRATE`，預設開啟）。

---

## 增補：Antigravity 來源與 Agent 詳細動作（2026-12-03）

| 欄位 | 內容 |
|------|------|
| 需求依據 | `.runtime/req-analyst/antigravity-source-20261203/spec.md` v1.0 |
| 開發計畫 | `.runtime/dev-pilot/antigravity-source-20261203/` |
| 使用者確認 | D1 Web 最小寫入權限、D2 共用庫單價唯讀、D3 子 Agent 排除於行為指標、D4 一律遮罩（2026-12-03） |
| 上線 | 見 [上線手冊](../guides/antigravity-upgrade-runbook.md)；資安確認與使用者告知待指派 |

- Antigravity 為獨立來源，取得 model／token（欄位語意未驗證）。
- 子 Agent 對話不列入協作行為指標與分數，用量與費用照計。
- 所有來源收集遮罩後的指令與工具參數（不含執行結果），不作為 Coaching 分析或 LLM 輸入。

---

## 增補：AgentInsight 桌面採集端（2026-12-31）

| 欄位 | 內容 |
|------|------|
| 需求依據 | `.runtime/req-analyst/agent-insight-20261231/spec.md` v1.0 |
| 開發計畫 | `.runtime/dev-pilot/agent-insight-20261231/` |
| 定位 | 以 Rust（Tauri）重寫的桌面採集端，功能涵蓋 AgentMonitor；資料存本機 SQLite，經 Ingest Service 寫入 `public`。屬 L1 採集，不含 Coaching 分析 |
| 上線 | 未上線；見[上線部署與合規檢核清單](../guides/agent-insight-rollout-checklist.md) |

### 分期

| 階段 | 內容 | 狀態（2026-12-31） |
|------|------|--------------------|
| 1 | Tauri 骨架、系統匣、SQLite、Claude 解析、今日總覽 | 開發版完成；與 AgentMonitor 對帳一致 |
| 2 | 合併對話紀錄、其他 Agent 來源、保存設定 | 開發版完成；Gemini CLI、Copilot 欄位未驗證 |
| 3 | 專案與任務類別分類 | 開發版完成；規則未校準 |
| 4 | Ingest Service 與非同步上報 | 開發版完成；正式環境未部署 |
| 5 | 功能對等、並存與去重驗收 | 有條件通過；系統匣選單與安裝檔未驗證 |

### 範圍界線

- 不取代 AgentMonitor；兩者可並存，沿用相同識別鍵避免重複計算。
- 本機任務類別、工具執行結果、Agent thinking 不上報，不進入 Coaching 分析或 LLM 輸入。
- 歷史資料搬移僅由本機紀錄重新匯入，不搬移既有資料庫內容。

