# AI Agent Behavior Intelligence & Coaching Platform

**文件版本：** V1.0  
**規劃日期：** 2026 年 11 月 2 日  
**專案類型：** AI Agent Monitoring / Behavior Intelligence / AI Coaching  
**開發週期：** 12 Weeks  
**試行對象：** 4 位 AI Agent 使用者  
**主要整合對象：** OpenAI Codex、Claude Code、Google Gemini  
**實作現況：** 2026-11-03 已依 `agent-coach-20261102` 計畫完成工程實作，與本文的差異與待辦見文末「十五、實作現況與差異」

---

# 一、專案背景與發展願景

## 1.1 專案背景

隨著生成式 AI 與 AI Agent 技術快速發展，企業研發人員已開始使用 Codex、Claude Code、Gemini 等不同 AI Agent 協助完成工作。

然而，企業在導入 AI Agent 後，通常只能掌握：

- 使用者使用了哪些 AI Agent。
- 使用頻率及 Session 數量。
- Prompt 與 Response。
- Token 使用量及 AI 成本。
- Skill 使用情況。
- AI Agent 執行紀錄。

這些資訊只能回答：

**「員工用了多少 AI？」**

卻無法回答更重要的問題：

1. 使用者是否真正善用 AI Agent？
2. 使用者如何透過 AI 思考與解決問題？
3. 使用者是否具備有效的 AI 協作能力？
4. 使用者是否懂得規劃及委派 Agent 任務？
5. 使用者是否能夠驗證 AI 的執行結果？
6. 如何協助使用者持續提升 AI 使用能力？
7. 如何根據使用者的行為，自動推薦應建立哪些 Skills？

因此，本專案希望將原有的 Agent Monitor，提升為具備行為分析、能力評估及個人化改善能力的 AI Agent 使用教練平台。

## 1.2 產品願景

產品正式定位為：

**AI Agent Behavior Intelligence & Coaching Platform**

中文名稱：

**AI Agent 行為智慧分析與使用教練平台**

產品發展分成三個層次：

| 層次 | 產品定位 | 核心價值 |
|---|---|---|
| Level 1 | AI Agent Monitoring | 掌握 AI 使用狀況 |
| Level 2 | AI Behavior Intelligence | 理解使用者如何運用 AI 工作 |
| Level 3 | AI Agent Coaching | 主動協助使用者提升 AI 協作能力 |

最終希望達成：

**從監控 AI 使用行為，進化到理解 AI 協作能力，再進一步成為使用者的 AI 工作教練。**

---

# 二、產品目標與核心功能

## 2.1 五大產品目標

| 目標 | 說明 | 預期成果 |
|---|---|---|
| AI Usage Monitoring | 整合不同 AI Agent 使用紀錄 | 統一監控平台 |
| Behavior Intelligence | 分析使用者的思考及工作模式 | 個人行為分析報告 |
| Capability Assessment | 評估 AI 協作成熟度 | 個人能力評估 |
| AI Improvement Coaching | 根據行為提出改善建議 | 個人改善計畫 |
| Skill Intelligence | 推薦及產生個人化 Skills | Skill Roadmap 與 Skill 草稿 |

## 2.2 整體功能架構

建議將平台分為六個主要模組。

```text
┌──────────────────────────────────────────────┐
│                  Agent Monitor               │
│                                              │
│    AI Agent Behavior Intelligence & Coaching │
├──────────────────────────────────────────────┤
│                                              │
│  1. AI Agent Monitoring                      │
│     使用量 / Session / Token / Cost          │
│                                              │
├──────────────────────────────────────────────┤
│                                              │
│  2. Session Intelligence                     │
│     Session 分析 / Task 識別 / 行為事件抽取    │
│                                              │
├──────────────────────────────────────────────┤
│                                              │
│  3. Behavior Intelligence                    │
│     Thinking Pattern / Working Pattern       │
│     Agent Collaboration / Skill Utilization  │
│                                              │
├──────────────────────────────────────────────┤
│                                              │
│  4. AI Capability Assessment                 │
│     問題定義 / 任務規劃 / 執行 / 驗證能力       │
│                                              │
├──────────────────────────────────────────────┤
│                                              │
│  5. AI Improvement Coach                     │
│     行為診斷 / 改善建議 / 學習路徑             │    
│                                              │
├──────────────────────────────────────────────┤
│                                              │
│  6. Skill Intelligence                       │
│     Skill Recommendation / Generation        │
│     Skill Roadmap / Skill Lifecycle          │
│                                              │
└──────────────────────────────────────────────┘
```

---

# 三、六大核心功能模組規劃

## Module 1：AI Agent Monitoring

### 功能目的

整合不同 AI Agent 的使用資料，建立統一的使用者及 Agent 監控平台。

### 整合對象

| Agent | 主要資料 |
|---|---|
| OpenAI Codex | Prompt、Response、Session、Tool、Token |
| Claude Code | Prompt、Response、Session、Tool、Skill |
| Google Gemini | Prompt、Response、Session、Tool |
 
實際可取得的資料欄位須依各 Agent 的紀錄格式及權限確認，不能假設所有 Agent 都提供相同資訊。

### 主要功能

1. Agent 使用紀錄整合。
2. Session 管理。
3. 使用者管理。
4. Token 與 Cost 統計。
5. Skill 使用統計。
6. Tool Calling 追蹤。
7. Agent 使用趨勢分析。

### 交付成果

建立統一的 AI Agent Usage Dashboard。

---

## Module 2：Session Intelligence

### 功能目的

將原始 Prompt、Response 及 Agent 執行紀錄，轉換成可供分析的標準化任務資料。

這是整個平台最重要的資料處理層。

### 主要分析功能

| 功能 | 說明 |
|---|---|
| Session Parsing | 解析不同 Agent 的紀錄 |
| Task Identification | 識別使用者實際執行的任務 |
| Task Classification | 任務分類 |
| Interaction Analysis | 分析使用者與 Agent 的互動 |
| Behavior Event Extraction | 抽取行為事件 |
| Evidence Mapping | 建立分析結果與原始資料的關聯 |

### 建議建立統一的 Task Category

例如：

- Research
- Coding
- Debugging
- Architecture Design
- Documentation
- Data Analysis
- Testing
- Project Planning
- Problem Solving

### 核心資料結構

```json
{
  "user_id": "MOK-001",
  "agent": "Codex",
  "session_id": "session-001",
  "task_id": "task-001",
  "task_category": "Coding",
  "behavior_events": [
    {
      "type": "requirement_refinement",
      "timestamp": "2026-11-02T08:00:00",
      "evidence_reference": "turn-015"
    },
    {
      "type": "tool_execution",
      "timestamp": "2026-11-02T08:05:00",
      "evidence_reference": "turn-020"
    }
  ]
}
```

### 交付成果

建立跨 Agent 的標準化 Session / Task / Behavior Event 資料模型。

---

## Module 3：Behavior Intelligence

### 功能目的

分析使用者如何運用 AI 解決問題、安排工作及協作。

這個模組不試圖推測使用者的真實心理，而是根據可觀察的互動及執行紀錄分析行為。

### 四大分析維度

**A. Thinking Pattern — 思考模式**

| 指標 | 分析內容 |
|---|---|
| Problem Definition | 問題定義能力 |
| Context Building | 背景資訊提供 |
| Problem Decomposition | 問題拆解能力 |
| Exploration | 方案探索能力 |
| Critical Thinking | 對 AI 結果的檢視 |
| Decision Making | 決策行為 |
| Requirement Refinement | 需求修正能力 |

**B. Working Pattern — 工作模式**

| 指標 | 分析內容 |
|---|---|
| Task Planning | 任務規劃 |
| Task Decomposition | 工作拆解 |
| Execution Management | 執行管理 |
| Iteration Management | 迭代管理 |
| Tool Utilization | 工具使用 |
| Result Verification | 結果驗證 |
| Completion Management | 任務完成管理 |
| Rework Management | 返工管理 |

**C. Agent Collaboration — Agent 協作**

| 指標 | 分析內容 |
|---|---|
| Agent Selection | Agent 選擇 |
| Model Utilization | 模型運用 |
| Skill Utilization | Skill 使用 |
| Tool Utilization | 工具運用 |
| Context Management | Context 管理 |
| Delegation | 任務委派 |
| Autonomy | 自主執行 |
| Multi-Agent Collaboration | 多 Agent 協作 |
| Human-in-the-loop | 人工介入管理 |

**D. Behavior Profile — 行為輪廓**

建立使用者的行為類型：

- Planner：規劃型。
- Explorer：探索型。
- Problem Solver：問題解決型。
- Executor：執行型。
- Reviewer：品質檢查型。
- Experimenter：實驗探索型。
- Orchestrator：Agent 協調型。

同一個人可以同時具備多種行為特徵。

### 交付成果

每位使用者產生一份 AI Behavior Intelligence Report。

---

## Module 4：AI Capability Assessment

### 功能目的

將行為分析進一步轉換成 AI 協作能力評估。

必須特別區分：

- 行為觀察：使用者做了什麼？
- 能力評估：使用者是否具備某項能力？
- 能力成長：使用者是否持續改善？

### 建議採用五級成熟度

| 等級 | 名稱 | 能力描述 |
|---|---|---|
| L1 | Basic User | 主要使用 AI 問答 |
| L2 | Effective User | 能利用 AI 完成一般工作 |
| L3 | Advanced User | 能規劃及管理 Agent 任務 |
| L4 | AI Orchestrator | 能運用 Skills、Tools、多 Agent 協作 |
| L5 | AI Native Professional | 能重新設計 AI Native 工作流程 |

### 評估維度

建議分別評估：

1. Thinking Maturity
2. Working Maturity
3. Agent Collaboration Maturity
4. Verification Maturity
5. Context Management Maturity

### 評分原則

不可以直接使用 Token 數量、Prompt 數量或 Skill 使用次數當成能力分數。

每一項能力評估必須包含：

- Observation
- Evidence
- Sample Size
- Confidence Score
- Observability Coverage

若資料不足，應顯示「無法評估」，而不是強制給分。

### 交付成果

個人 AI Collaboration Maturity Report。

---

## Module 5：AI Improvement Coach

### 功能目的

這是產品從 Monitoring 進化到 Coaching 的核心。

系統不只是告訴使用者哪裡需要改善，而是主動提出改善方法及可執行的行動。

### 5.1 行為診斷

例如：

| 觀察行為 | 可能問題 |
|---|---|
| 經常直接要求 Agent 修改大型模組 | 缺乏事前規劃 |
| 多次反覆修改相同需求 | 需求定義不完整 |
| 很少要求 Agent 執行測試 | 驗證流程不足 |
| 經常重複相同類型的任務 | 尚未建立可重用工作流程 |
| 很少使用適用的 Skills | Skill 能力尚未充分運用 |
| 大量使用高階模型處理簡單任務 | 模型選擇可能不夠有效率 |

上述是診斷假設，必須搭配實際證據及資料完整度確認。

### 5.2 個人化改善建議

每項建議包含：

| 欄位 | 說明 |
|---|---|
| Observation | 觀察到的行為 |
| Evidence | 支持觀察的紀錄 |
| Problem | 可能存在的問題 |
| Recommendation | 改善建議 |
| Action Plan | 具體執行方式 |
| Expected Impact | 預期效益 |
| Priority | 優先程度 |

### 5.3 個人 AI 能力成長計畫

例如：

**MOK 個人改善計畫（模擬）**

| 優先級 | 改善方向 | 建議行動 |
|---|---|---|
| High | Task Planning | 建立 Planner Skill |
| High | Result Verification | 建立 QA Reviewer Skill |
| Medium | Requirement Definition | 建立 Requirement Analysis Skill |
| Medium | Agent Collaboration | 建立 Multi-Agent Workflow Skill |
| Medium | Context Management | 建立 Context Engineering Skill |

### 交付成果

每位使用者取得一份 Personal AI Improvement Plan。

---

## Module 6：Skill Intelligence

### 功能目的

這是整個產品最值得發展的特色之一。

透過使用者的行為分析，自動推薦使用者應該建立哪些 Skills，甚至協助產生 Skill 初始檔案。

讓平台從「告訴使用者如何改善」，進一步進化成「直接提供改善工具」。

### 6.1 Skill Recommendation Engine

根據使用者行為與任務類型，推薦適合的 Skill。

例如：

| 使用者行為 | 推薦 Skill | Skill 功能 |
|---|---|---|
| 經常進行技術方案比較 | Technical Evaluation | 建立技術評估矩陣 |
| 經常處理大型開發任務 | Task Planning | 自動拆解任務 |
| 經常修改需求 | Requirement Analysis | 需求分析與規格確認 |
| 缺乏程式測試 | QA Reviewer | 建立測試與驗收流程 |
| 經常進行除錯 | Debugging Assistant | 標準化除錯程序 |
| 經常撰寫技術文件 | Documentation | 文件產生與檢查 |
| 經常使用不同 Agent | Agent Orchestration | 建立 Agent 分工流程 |

### 6.2 Skill Generation

系統應具備自動產生 Skill 草稿的能力。

例如，推薦建立：

`task-planning/SKILL.md`

初始內容：

```markdown
---
name: task-planning
description: >
  Analyze complex tasks and create
  structured execution plans.
---

# Task Planning Skill

## Objective

Help users plan complex tasks
before execution.

## Workflow

1. Analyze user requirements.
2. Identify project constraints.
3. Break tasks into subtasks.
4. Define execution sequence.
5. Identify dependencies.
6. Define expected deliverables.
7. Define acceptance criteria.

## Output

- Task Overview
- Task Breakdown
- Execution Plan
- Dependencies
- Risk Assessment
- Acceptance Criteria
```

### 6.3 Skill Lifecycle Management

建議建立完整的 Skill 管理機制：

```text
Behavior Analysis
       │
       ▼
Skill Recommendation
       │
       ▼
Skill Draft Generation
       │
       ▼
User Review & Approval
       │
       ▼
Skill Installation
       │
       ▼
Skill Usage Monitoring
       │
       ▼
Skill Effectiveness Evaluation
       │
       ▼
Skill Optimization
```

注意：第一版只產生草稿，由使用者確認後才安裝或部署，不應直接修改使用者現有的 Agent 環境。

### 交付成果

每位試行者至少取得一份個人化 Skill Roadmap，以及一份可供確認的 Skill 草稿。

---

# 四、整體技術架構規劃

## 4.1 架構設計原則

考量現有 Agent Monitor 已經具備資料監控基礎，第一期不建議重新設計整套系統。

建議沿用現有技術架構，增加行為分析及教練模組。

### 建議架構

```text
┌──────────────────────────────────────────────┐
│                  Data Sources                │
│                                              │
│    Codex       Claude Code       Gemini      │
│      │              │              │         │
└──────┼──────────────┼──────────────┼─────────┘
       │              │              │
       ▼              ▼              ▼
┌──────────────────────────────────────────────┐
│             Agent Data Connectors             │
│                                              │
│  Log Parser / Data Normalization / Scheduler │
└──────────────────────┬───────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────┐
│                Data Storage                   │
│                                              │
│  PostgreSQL                                  │
│  User / Session / Task / Event / Agent       │
│  Token / Cost / Skill / Evidence             │
└──────────────────────┬───────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────┐
│             Intelligence Engine              │
│                                              │
│  1. Session Analyzer                         │
│  2. Task Classifier                          │
│  3. Behavior Analyzer                        │
│  4. Capability Evaluator                     │
│  5. Evidence & Confidence Engine              │
└──────────────────────┬───────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────┐
│                Coaching Engine                │
│                                              │
│  1. Behavior Diagnosis                      │
│  2. Improvement Recommendation               │
│  3. Skill Recommendation                     │
│  4. Skill Generation                         │
│  5. Personal Skill Roadmap                   │
└──────────────────────┬───────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────┐
│                 Presentation                  │
│                                              │
│  Individual Dashboard                        │
│  Behavior Intelligence Report                │
│  Capability Assessment                       │
│  AI Improvement Coach                        │
│  Skill Management                            │
│                                              │
└──────────────────────────────────────────────┘
```

## 4.2 技術組件建議

| 層級 | 建議技術 | 用途 |
|---|---|---|
| Frontend | 沿用現有前端 | Dashboard / Report |
| API | FastAPI | API 與服務管理 |
| Database | PostgreSQL | 結構化資料 |
| AI Analysis | LLM API / Local LLM | 行為分析 |
| Analysis Engine | Python | 指標計算與分析 |
| Scheduler | APScheduler / 現有 Scheduler | 定期分析 |
| Skill Engine | SKILL.md Generator | Skill 產生 |
| Report Engine | HTML / PDF | 報告產生 |

### AI 模型使用策略

不建議所有分析工作都使用最昂貴的模型。

建議採用分層模型策略：

| 工作類型 | 模型策略 |
|---|---|
| Log Parsing | Python Rule-based |
| Task Classification | 輕量 LLM |
| Behavior Analysis | 中高階 LLM |
| Capability Assessment | 規則 + LLM |
| Coaching Recommendation | 中高階 LLM |
| Skill Generation | 高品質 Coding LLM |

---

# 五、12 週 MVP 開發實施計畫

這是本專案最重要的落地部分。

建議以 12 週完成第一個可試行版本，而不是一次開發完整平台。

## Phase 1：資料整合與分析基礎（Week 1–3）

| 週次 | 工作項目 | 具體工作 | 交付成果 |
|---|---|---|---|
| W1 | Data Assessment | 盤點 Codex、Claude、Gemini 資料格式 | Data Inventory |
| W1 | Data Model | 定義 User、Session、Task、Event | Data Schema |
| W2 | Data Integration | 整合各 Agent 原始紀錄 | Unified Data Pipeline |
| W2 | Data Normalization | 建立統一事件格式 | Normalized Events |
| W3 | Session Analyzer | Session 解析與任務識別 | Session Analyzer |
| W3 | Data Quality | 檢查資料完整度與可觀測性 | Data Quality Report |

**Phase 1 驗收條件：**

- 三種 Agent 資料能進入統一資料模型。
- 能夠識別 User、Agent、Session。
- 能夠將 Session 分析成 Task。
- 能夠回溯原始互動紀錄。
- 能夠呈現各 Agent 資料完整度。

## Phase 2：行為分析與能力評估（Week 4–7）

| 週次 | 工作項目 | 具體工作 | 交付成果 |
|---|---|---|---|
| W4 | Behavior Event | 建立行為事件分類 | Behavior Event Engine |
| W4 | Task Classification | 建立任務分類 | Task Classification |
| W5 | Thinking Analysis | 分析思考模式 | Thinking Report |
| W5 | Working Analysis | 分析工作模式 | Working Report |
| W6 | Agent Collaboration | 分析 Agent、Skill、Tool 使用 | Collaboration Report |
| W6 | Behavior Profile | 建立使用者行為輪廓 | Behavior Profile |
| W7 | Capability Assessment | 建立能力評估模型 | Capability Score |
| W7 | Evidence Mapping | 建立證據追溯及信心度 | Evidence Engine |

**Phase 2 驗收條件：**

- 能夠產生 Thinking Pattern。
- 能夠產生 Working Pattern。
- 能夠產生 Agent Collaboration Analysis。
- 能夠產生 User Behavior Profile。
- 能夠產生能力評估。
- 每個評估結論都能追溯證據。
- 資料不足時可以顯示無法評估。

## Phase 3：AI Improvement Coach（Week 8–9）

| 週次 | 工作項目 | 具體工作 | 交付成果 |
|---|---|---|---|
| W8 | Behavior Diagnosis | 根據行為識別改善機會 | Diagnosis Engine |
| W8 | Recommendation | 產生個人化改善建議 | Recommendation Engine |
| W9 | Improvement Plan | 產生改善行動計畫 | Personal Improvement Plan |
| W9 | Report Generator | 整合分析及改善建議 | Individual Report |

**Phase 3 驗收條件：**

- 每位使用者能產生一份改善報告。
- 每項建議包含觀察、證據、建議及預期效益。
- 改善建議能依優先程度排序。
- 使用者可以檢視及回饋建議。

## Phase 4：Skill Intelligence（Week 10–11）

| 週次 | 工作項目 | 具體工作 | 交付成果 |
|---|---|---|---|
| W10 | Skill Mapping | 建立行為與 Skill 對應規則 | Skill Recommendation Engine |
| W10 | Skill Roadmap | 產生個人化 Skill Roadmap | Skill Roadmap |
| W11 | Skill Generator | 自動產生 SKILL.md 草稿 | Skill Generator |
| W11 | Skill Review | 提供檢視及確認機制 | Skill Review Interface |

**Phase 4 驗收條件：**

- 能根據使用者行為推薦 Skills。
- 能說明推薦理由。
- 能產生可用的 SKILL.md 草稿。
- 使用者可以確認、修改或拒絕。
- 不會未經同意直接部署 Skill。

## Phase 5：整合測試與試行（Week 12）

| 工作項目 | 具體工作 | 交付成果 |
|---|---|---|
| System Integration | 整合所有功能模組 | MVP |
| Dashboard | 完成主要視覺化介面 | Dashboard |
| User Testing | 4 位使用者試行 | User Feedback |
| Report Validation | 檢查報告正確性 | Validation Report |
| Skill Validation | 驗證產生的 Skill | Skill Test Report |
| Final Review | 專案驗收 | MVP Acceptance |

### 12 週預計交付成果

1. 一套跨 Agent 使用監控平台。
2. 一套 Session / Task 分析引擎。
3. 一套 AI Behavior Intelligence Engine。
4. 一套 AI Capability Assessment。
5. 一套 AI Improvement Coach。
6. 一套 Skill Recommendation Engine。
7. 一套 Skill Generator。
8. 四份個人 AI 行為分析報告。
9. 四份個人 AI Improvement Plan。
10. 四份個人 Skill Roadmap。

---

# 六、產品介面規劃

建議第一版設計六個主要功能頁面。

| 頁面 | 主要功能 |
|---|---|
| 1. Overview Dashboard | AI 使用狀況及整體分析 |
| 2. User Behavior | 個人思考及工作模式 |
| 3. Capability Assessment | AI 協作能力評估 |
| 4. AI Coach | 個人改善建議 |
| 5. Skill Intelligence | Skill 推薦及產生 |
| 6. Behavior Evolution | 長期能力成長追蹤 |

### 個人 Dashboard 建議

以 MOK 為例：

```text
┌─────────────────────────────────────────┐
│       AI Agent Behavior Intelligence    │
├─────────────────────────────────────────┤
│                                         │
│  AI Collaboration Maturity              │
│                                         │
│              L3                         │
│        Advanced User                    │
│                                         │
├─────────────────────────────────────────┤
│                                         │
│  Thinking       Working                 │
│  Pattern        Pattern                 │
│                                         │
│  Explorer       Planner                 │
│  Problem Solver Executor                │
│                                         │
├─────────────────────────────────────────┤
│                                         │
│  Agent Collaboration                    │
│  Codex / Claude / Gemini                │
│                                         │
├─────────────────────────────────────────┤
│                                         │
│  AI Improvement Coach                   │
│                                         │
│  1. 建立 Task Planning Skill             │
│  2. 建立 QA Reviewer Skill               │
│  3. 改善 Agent Delegation               │
│                                         │
├─────────────────────────────────────────┤
│                                         │
│  Recommended Skills                     │
│                                         │
│  [Task Planning]                        │
│  [QA Reviewer]                          │
│  [Technical Evaluation]                 │
│                                         │
└─────────────────────────────────────────┘
```

*以上為介面概念，非實際分析結果。*

---

# 七、專案管理與人力配置

## 7.1 建議開發團隊

MVP 建議採用精簡團隊。

| 角色 | 人數 | 工作內容 |
|---|---:|---|
| Product Manager | 1 | 需求、規劃及驗收 |
| Backend Engineer | 1 | API、資料整合、分析服務 |
| AI Engineer | 1 | LLM、行為分析、Skill Generator |
| Frontend Engineer | 1 | Dashboard、Report、Coach UI |
| QA Engineer | 0.5 | 測試及品質驗證 |

**建議配置：3.5～4.5 人。**

若目前團隊已有 Agent Monitor 基礎，Backend 及 Frontend 可由現有開發人員兼任，降低新增人力需求。

## 7.2 開發管理方式

建議採用每週 Sprint。

每週必須具備：

- Sprint Goal
- Development Tasks
- Expected Deliverables
- Acceptance Criteria
- Demo
- Issue Review

不要只以程式完成度作為進度依據，應以實際可操作的功能作為驗收標準。

---

# 八、品質管理與風險控制

這個產品涉及 AI 對使用者行為與能力的分析，因此必須特別注意分析可信度及資料治理。

| 風險 | 可能問題 | 改善方式 |
|---|---|---|
| Data Inconsistency | 不同 Agent 資料格式不同 | 建立統一資料模型 |
| Data Observability | 某些 Agent 無法取得完整紀錄 | 顯示資料完整度 |
| AI Hallucination | AI 產生不正確分析 | Evidence-based Analysis |
| Scoring Bias | 不同 Agent 使用者評分不公平 | 統一評估標準 |
| False Assessment | 資料不足仍然給分 | Confidence Threshold |
| Privacy | Prompt 可能包含機密資料 | 脫敏及存取控制 |
| Skill Risk | 自動產生不安全 Skill | 人工審核與沙盒測試 |
| Over-automation | 教練建議變成強制要求 | 使用者自主選擇 |

### 特別重要的設計原則

Agent Monitor 的報告不應直接用於員工績效排名。

平台的目的是：

**協助使用者提升 AI 協作能力，而不是監控或評斷員工個人價值。**

---

# 九、MVP 成功驗收指標（KPI）

建議在 12 週結束時，以以下指標判斷是否成功。

| 類別 | 驗收指標 | 目標 |
|---|---|---:|
| Data Integration | 支援 Agent 整合 | 3 種 |
| Data Processing | 可解析 Session | ≥95%（可解析樣本） |
| Behavior Analysis | 完成四大行為分析 | 100% 試行者 |
| Evidence | 分析結論可追溯率 | ≥95% |
| Assessment | 能力評估及信心度呈現 | 100% 試行者 |
| Coaching | 個人化改善建議 | 每人 ≥3 項 |
| Skill Recommendation | Skill 推薦 | 每人 ≥3 項 |
| Skill Generation | 產生 Skill 草稿 | 每人 ≥1 份 |
| User Testing | 完成使用者試行 | 4 人 |

補充：資料解析率應以已取得且格式可辨識的樣本計算；證據可追溯率也應以有充分資料支持的分析結論計算，避免把資料缺失誤認為系統成功。

---

# 十、第二階段產品發展規劃

12 週完成後，建議進入第二階段。

第一期重點是「分析與建議」，第二期則是「持續改善與主動教練」。

| 功能 | 第一階段 MVP | 第二階段 |
|---|---|---|
| Agent Monitoring | 基本監控 | 更多 Agent 整合 |
| Behavior Analysis | Session 分析 | 長期行為分析 |
| Capability Assessment | 基礎能力評估 | 能力成長追蹤 |
| AI Coaching | 改善建議 | 主動教練 |
| Skill Recommendation | 規則及 AI 推薦 | 動態推薦 |
| Skill Generation | 產生草稿 | Skill 自動優化 |
| Skill Management | 人工確認 | 生命週期管理 |
| Team Intelligence | 基本統計 | 團隊能力分析 |
| Organization Intelligence | 暫不納入 | 企業 AI 成熟度分析 |

### 第二階段值得發展的功能

**1. Personal AI Coach**

能夠持續觀察使用者的工作模式，主動提供改善建議。

**2. Skill Evolution**

分析 Skill 的實際使用效果，持續調整及優化 Skill。

**3. AI Workflow Recommendation**

根據使用者工作習慣，自動推薦適合的 Agent Workflow。

**4. Team AI Intelligence**

分析團隊成員的 AI 協作模式，找出團隊共同需要提升的能力。

**5. AI Capability Development**

建立企業內部 AI 能力發展路徑，協助研發團隊逐步邁向 AI Native 工作模式。

---

# 十一、專案預算與資源估算

目前尚未取得實際團隊薪資、既有系統成本及模型使用量，因此不宜直接給出看似精確的專案金額。

建議先採用人月估算。

以 12 週、約 3 個月計算：

| 角色 | 預估投入 | 人月 |
|---|---:|---:|
| Product Manager | 50% | 1.5 |
| Backend Engineer | 100% | 3 |
| AI Engineer | 100% | 3 |
| Frontend Engineer | 100% | 3 |
| QA Engineer | 50% | 1.5 |
| **合計** | | **12 人月** |

另需估算：

- LLM API 或本地模型運算資源。
- 開發及測試環境。
- 儲存空間。
- 系統監控。
- 部署及維運成本。

若沿用既有 Agent Monitor 的資料庫、API 與前端，預期可以降低開發成本。

---

# 十二、專案最終交付與驗收

12 週結束時，應完成以下交付：

| 項目 | 交付內容 |
|---|---|
| Product Specification | 正式產品規格書 |
| System Architecture | 系統架構文件 |
| Data Model | 統一資料模型 |
| Agent Connectors | 三種 Agent 資料整合 |
| Behavior Engine | 行為分析引擎 |
| Assessment Engine | 能力評估引擎 |
| Coaching Engine | 個人化改善教練 |
| Skill Engine | Skill 推薦及產生 |
| Dashboard | 使用者介面 |
| Individual Reports | 四份個人報告 |
| Skill Roadmap | 四份個人 Skill Roadmap |
| Test Report | 系統測試及驗收報告 |

---

# 十三、產品最終定位與發展策略

我認為 Agent Monitor 最值得發展的，不是再增加更多的 Token 統計、Cost Dashboard 或 Agent 使用排行榜。

而是建立一個完整的 AI 協作能力提升循環。

建議將產品核心設計為：

## AI Behavior → Intelligence → Coaching → Skill → Improvement

```text
       AI Agent Usage
              │
              ▼
       Behavior Analysis
              │
              ▼
       Capability Assessment
              │
              ▼
        AI Coach Diagnosis
              │
              ▼
      Improvement Recommendation
              │
              ▼
       Skill Recommendation
              │
              ▼
        Skill Generation
              │
              ▼
       User Applies Skills
              │
              ▼
       Behavior Re-evaluation
              │
              └───────────────┐
                              │
                              ▼
                     Continuous Improvement
```

這個循環會讓平台逐漸累積使用者的 AI 協作經驗，並持續優化改善建議。

### 最終產品的三個價值

| 產品價值 | 使用者得到什麼 |
|---|---|
| Intelligence | 知道自己如何使用 AI |
| Coaching | 知道自己應該如何改善 |
| Enablement | 直接取得可以改善工作方式的 Skills |

最終，Agent Monitor 不只是 AI Agent Monitoring Tool，而是：

**AI Agent Behavior Intelligence & Coaching Platform**

一個能夠理解使用者如何運用 AI、分析其協作能力、提供個人化改善建議，並透過 Skill 建立協助使用者持續成長的平台。

---

## 十四、專案啟動建議

我建議這個專案正式啟動時，不要一開始就進入 LLM 分析功能開發，而是先確認以下三件事：

**第一：確認現有資料能做到什麼程度。**

盤點 Codex、Claude Code、Gemini 現有資料，確認 Prompt、Response、Tool、Skill、Token、Cost 等欄位的實際可取得程度。

**第二：建立統一的行為分析標準。**

先定義 Thinking、Working、Agent Collaboration 三大行為維度，以及每項指標的判斷規則與證據要求。

**第三：先做出一位使用者的完整報告。**

以 MOK 作為第一個 PoC 對象，先驗證從原始 Session 到行為分析、能力評估、改善建議及 Skill 推薦的完整流程，再擴展至另外三位使用者。

這樣可以避免一開始就投入大量開發，最後才發現資料不足以支持原先設計的分析功能。

**我的最終建議：以 12 週完成 MVP，以四位使用者作為第一批試行對象。第一期最重要的成功標準，不是完成多少功能，而是能否真正讓使用者透過 Agent Monitor 發現自己的 AI 使用盲點，取得具體改善建議，並建立可以實際使用的 Skills。**

---

# 十五、實作現況與差異（2026-11-03）

本文為 2026-11-02 的規劃文件（V1.0），以下記錄 `agent-coach-20261102` 開發計畫（2026-11-02 完成 execute，詳見 `.runtime/dev-pilot/agent-coach-20261102/summary.md`）實際落地的情況。本文中的分數、MOK 範例與 L3 評級仍為**模擬／示範資料**。

## 15.1 對照六大模組

| 本文模組 | 實作現況 |
|---|---|
| Module 1：AI Agent Monitoring | 沿用既有 AgentMonitor／MonitorWeb，未修改 `apps/agent-monitor`；新功能全部在 `apps/agent-monitor-web`，Coaching 表以 `coach_` 前綴建於 `web` schema（migration 002～010） |
| Module 2：Session Intelligence | 已實作：Session = 任務、任務分類、行為證據庫與 Evidence Explorer、Coverage |
| Module 3：Behavior Intelligence | 已實作：效率指標、維度分數、行為輪廓、Agent 策略；偵測採 A／B／C 分層（`rule`／`rule_then_llm`／`llm`） |
| Module 4：Capability Assessment | 已實作成熟度 L1–L5；資料不足時不評等；分數全部標示 `uncalibrated` |
| Module 5：AI Improvement Coach | 已實作：改善建議、三階段改善計畫、建議回饋 |
| Module 6：Skill Intelligence | 已實作：推薦、Roadmap、草稿、掃描、審核、下載 |

另已實作：Dashboard 八大區塊、Individual／Team／Organization 報告（含匯出）、月度快照與成長趨勢（原屬第二階段）、MVP 指標（KPI）量測。

## 15.2 與本文的差異

| 項目 | 本文規劃 | 實作現況 |
|---|---|---|
| 開發週期與人力 | 12 週、3.5～4.5 人、12 人月 | 以單人搭配 AI 協作的開發計畫（11 個步驟）完成，不訂時程；本文週期與人月僅作範圍參考 |
| 整合對象 | Codex、Claude Code、Gemini | 沿用 AgentMonitor 既有來源；真實資料以 Claude Code 為主、使用者少，多 Agent／跨 Agent／團隊彙總缺少真實驗證 |
| Skill Lifecycle | 含 Skill Installation、Effectiveness Evaluation、Optimization | 僅到「審核後下載或複製」，**不自動安裝、不寫入任何 Agent 目錄**；使用效果追蹤為並列顯示被呼叫次數與相關指標 |
| Skill 沙盒測試（第八章） | 人工審核與沙盒測試 | 改為格式驗證、機密與危險指令掃描、人工審核；**沙盒測試未實作**（草稿僅文字、不執行） |
| 報告引擎 | HTML／PDF | JSON／Markdown／列印版 HTML，不含 PDF／Word（可由瀏覽器列印另存 PDF） |
| 試行 | 4 位使用者試行 | **未進行**（缺真實使用者與真實 LLM）；提供 KPI 量測與人工審閱工具，系統如實顯示「未達標」 |
| Behavior Evolution | 第二階段 | 已提前實作月度快照與趨勢，需累積 ≥2 個月快照才有趨勢 |
| LLM | 分層模型策略 | 已實作提供者抽象、分層設定、快取與稽核；模型與預算尚未決定（Q10：部署為「混合」），**未對真實模型驗證** |

## 15.3 第九章 KPI 現況

| 驗收指標 | 目標 | 現況 |
|---|---:|---|
| 支援 Agent 整合 | 3 種 | 沿用既有來源，尚未以三種來源的真實資料驗證 |
| 可解析 Session | ≥95% | 已提供量測；結果依真實資料而定 |
| 分析結論可追溯率 | ≥95% | 已提供量測；無來源參照的輸出一律丟棄 |
| 每人改善建議／Skill 推薦 | ≥3 項 | 目前環境未達標（真實資料僅 1 項建議；Thinking／Working 與語意類建議因無 LLM 顯示「資料不足」） |
| Skill 草稿 | 每人 ≥1 份 | 流程已實作，7 個範本通過掃描；LLM 改寫草稿未驗證 |
| 使用者試行 | 4 人 | 未進行 |

## 15.4 待辦與限制

1. 補上 LLM 模型與預算，於「規則與 LLM」設定後以真實資料重跑分析批次。
2. 執行人工語意抽樣（管理頁「人工審閱」），依結果調整規則、prompt 與偵測層級；第十四章的 PoC 檢查點尚待完成。
3. 累積多人、多月資料後校準分數；進行真實使用者試行。
4. 合規：目前對象僅限內部、由管理員對應的使用者；擴大對象前須重新評估隱私與勞動合規。報告不得作為績效排名依據（與第八章原則一致）。
5. 尚未驗證：大資料量效能、行動版版面、月度快照排程於真實月份的行為。
