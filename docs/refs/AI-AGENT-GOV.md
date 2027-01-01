# AI Agent 治理與研發效能管理制度（AI Agent Governance & Engineering Productivity Management）

企業替研發團隊購買 AI Agent Team 帳號後，真正的管理重點不是「誰用了多少次 AI」，而是要建立一套能回答以下問題的 AI Agent 治理與研發效能管理制度（AI Agent Governance & Engineering Productivity Management）：

- 使用管理： 哪些人、哪些專案、使用哪些 Agent？使用是否符合公司政策？
- 成本管理： 每個團隊、專案、任務花了多少錢？成本是否合理？有沒有浪費？
- 產出管理： AI 實際交付了多少可用的程式碼、測試、文件與功能？品質如何？
- 效益管理： AI 是否縮短開發週期、降低缺陷、提高研發產能？
- 風險管理： 原始碼、客戶資料、機密文件是否受到保護？Agent 的操作是否可追溯？

我的建議是將它設計成企業內部的 AI Agent FinOps + Engineering Management 平台，把帳號、使用紀錄、費用、任務、Git、CI/CD 與品質資料整合，而不是只依賴 AI 服務商提供的用量報表。

## 一、整體管理架構

## 企業 AI Agent 管理中心

AI Agent Governance & Management

1\. 帳號與使用管理

人員、席次、權限、Agent 使用政策、活躍度

2\. 成本與資源管理

訂閱費、API 費、Token、模型成本、預算

3\. 任務與產出管理

需求、程式碼、PR、測試、文件、任務完成率

4\. 品質與風險管理

Code Review、缺陷、安全掃描、稽核軌跡

5\. 管理儀表板與效益分析

人員 × 專案 × 任務 × Agent × 成本 × 品質 × 交付效益

資料來源：AI 服務商管理 API／帳單、公司 IAM、專案管理系統、Git、CI/CD、測試與安全掃描工具。

這裡有一個重要的設計原則：不要把 AI 帳號當成最小的管理單位，應以「研發任務」作為串接使用量、成本與產出的核心單位。

例如，一位工程師使用 AI Agent 完成一個 API 功能，系統應能追蹤這項任務使用了哪些 Agent、產生多少成本、修改哪些程式碼、通過哪些測試，以及最後是否合併與發布。

## 二、管理制度應該怎麼設計？

我會將整套制度拆成四個管理層級，避免只看到帳號用量，卻看不到研發價值。

### 1. 帳號與使用管理

企業買下的 Team 席次，應該視為一項可管理的企業資源。

| 管理項目  | 建議管理方式                           |
| ----- | -------------------------------- |
| 帳號資產  | 員工、部門、職務、帳號狀態、席次費用               |
| 使用狀況  | 活躍天數、使用頻率、使用的模型與工具               |
| 專案歸屬  | 每次重要工作都關聯專案、需求單或任務編號             |
| 權限管理  | 依角色控制 Repository、文件、MCP、終端機與部署權限 |
| 席次最佳化 | 定期檢查閒置席次、重複購買及不必要的高階方案           |
| 稽核    | 帳號異動、權限變更、Agent 執行及核准紀錄          |

建議區分三種角色：

- 企業管理員： 管理帳號、授權、政策及整體預算。
- 研發主管／Tech Lead： 管理專案、任務、品質及團隊效益。
- 工程師： 使用核准的 Agent，並將重要工作成果關聯至研發任務。

有一個實務上的限制必須注意：如果採購的是第三方 AI Agent Team 訂閱，服務商未必提供完整的逐次執行紀錄、Token 或任務成本 API。帳號活躍度可以從管理後台取得，但不能假設每個 Agent 的所有執行細節都能直接匯出。

### 2. 成本管理：不能只看訂閱費

建議將 AI 研發成本分為四類：

| 成本項目   | 計算方式                |
| ------ | ------------------- |
| 席次成本   | Team 訂閱費、授權數量       |
| 模型成本   | API、Token、推論用量及額外計費 |
| 執行環境成本 | 雲端執行環境、GPU、CI/CD、儲存 |
| 人工成本   | 工程師操作、審查、修正及返工時間    |

其中，席次訂閱費和用量型 API 費用應分開管理，避免重複計算。

最值得追蹤的指標不是單純的「每月 AI 花費」，而是：

\\[ \text{單位有效產出成本} = \frac{\text{AI 總成本}}{\text{驗收通過的任務數}} \\]

例如，同樣花費 NT$10,000：

- 團隊 A 完成 20 個驗收通過的任務：每個任務 NT$500。
- 團隊 B 完成 50 個驗收通過的任務：每個任務 NT$200。

這只是示範，不能直接據此判定 B 的績效較好，因為任務難度、品質要求與人工審查時間可能不同。企業應依任務類型分組比較。

FinOps Foundation 也建議將技術支出與實際業務成果連結，並建立每項工作負載的成本與價值指標。

[image](https://www.google.com/s2/favicons?domain=https://www.finops.org\&sz=32)

finops.org

+1



### 3. 產出管理：以研發交付物為核心

這是整個制度最重要的部分。

不要只統計 AI 產生多少行程式碼、呼叫多少次工具或建立多少個 Pull Request。這些數字容易被灌水，也不一定代表實際價值。

應將產出分成四層：

第一層：任務完成度

需求分析、程式修改、Bug 修復、文件產生、測試案例建立。

指標：任務完成率、驗收通過率、任務週期。

第二層：工程交付品質

程式碼是否合併、CI 是否通過、測試覆蓋與安全掃描結果。

指標：PR 合併率、測試通過率、缺陷率、返工率。

第三層：研發流程效能

從需求建立、開發、審查、測試到部署的整體流程。

指標：Lead Time、部署頻率、變更失敗率、復原時間。

第四層：業務與組織價值

是否提早交付產品、縮短客戶需求等待時間、降低維護負擔。

指標：交付週期改善、節省工時、返工成本及產品效益。

上述第三層可參考 DORA 的軟體交付指標；其研究也強調，AI 的效果取決於整體工程能力與組織流程，而不是只看個人使用工具的頻率。

[image](https://www.google.com/s2/favicons?domain=https://dora.dev\&sz=32)

Research

+1



### 4. 品質與風險管理

Agent 能自主操作工具後，管理範圍就不只是程式碼。

至少應制定以下政策：

- 程式碼： 所有 AI 產出的程式碼都必須經過既有的審查及測試流程。
- 系統權限： 開發、測試與正式環境分離；正式環境部署需要核准。
- 資料存取： 限制 Agent 可讀取的 Repository、機密文件、憑證與客戶資料。
- 工具權限： 對 MCP、Shell、資料庫寫入、外部 API 等設定允許清單。
- 可追溯性： 記錄任務編號、執行身分、工具呼叫、結果、核准及例外事件。
- 異常處理： 設定成本超標、重複執行、異常工具呼叫與權限違規的告警。

這些要求應納入公司原有的 IAM、資安及 SDLC 流程，而不是另建一套彼此獨立的規則。

[image](https://www.google.com/s2/favicons?domain=https://openai.com\&sz=32)

OpenAI

+1



## 三、如何把 AI 使用紀錄與實際研發成果串起來？

這是系統能否落地的關鍵。建議建立一個共用的 AI Work Ledger（AI 工作與成本台帳），將不同工具的紀錄整合到同一個資料模型。

AI Agent 使用來源

ChatGPT Team／Enterprise、Claude、Codex、IDE Agent、內部 Agent

資料收集與標準化層

管理 API、Usage API、帳單匯入、Webhook、Git／CI 事件

### AI Work Ledger

使用紀錄

人員、模型、時間、用量

成本紀錄

訂閱分攤、API、執行成本

任務紀錄

需求、專案、驗收狀態

成果紀錄

PR、測試、缺陷、發布

### 管理儀表板與分析

帳號利用率｜專案成本｜有效產出｜品質趨勢｜AI 投資報酬率

### 建議的資料關聯方式

每個研發任務建立唯一的 `work_item_id`，並盡可能記錄以下關聯：

| 資料欄位                | 範例                     |
| ------------------- | ---------------------- |
| `employee_id`       | E102                   |
| `team_id`           | Backend-Team           |
| `project_id`        | PRJ-2026-08            |
| `work_item_id`      | DEV-1234               |
| `agent_id`          | Claude Code            |
| `model_id`          | 實際使用的模型                |
| `usage_session_id`  | Agent 執行工作階段           |
| `cost_amount`       | 該工作階段可歸屬的成本            |
| `pr_id`             | GitHub Pull Request 編號 |
| `ci_status`         | 測試及建置結果                |
| `acceptance_status` | 待驗收／通過／退回              |

注意：不是所有商用 Agent 都能直接提供 `usage_session_id` 或逐任務成本。如果來源不支援，應透過工作階段代理、任務標記、Git 整合或人工歸屬建立關聯，並明確標記資料的可信度；不要假裝所有成本都能精確追溯到個別任務。

## 四、主管每天、每週、每月應看什麼？

建議分成三種管理視角，而不是讓所有人看同一張報表。

## 研發主管儀表板

席次利用率

# 85%

示意值

任務驗收通過率

# 78%

示意值

本月 AI 總成本

# NT$ 120K

示意值

平均任務週期

# -18%

相較基準期，示意值

主管應關注團隊整體效能、品質、成本及交付趨勢，而不是只看誰使用 AI 最頻繁。

## 財務與 IT 管理儀表板

- 實際支出與預算差異
- 各產品、部門及專案的費用分布
- 席次閒置率、續約日期及重複授權
- API 用量異常、預算超標及高成本工作負載

## 資安與稽核儀表板

- 未核准的 AI 工具及模型
- 高風險工具呼叫與權限違規
- 敏感資料存取與外傳事件
- 未經審查的程式碼、部署及政策例外

上面數字純粹是儀表板示例，不是實際企業數據或建議績效標準。

## 五、如何衡量 AI Agent 的真正投資報酬率？

企業很容易犯一個錯誤：將 AI 產生的程式碼數量，直接換算成節省的人力成本。

比較合理的方法是同時衡量三個面向：

1. 投入成本： 訂閱、API、運算資源、人工審查及返工。
2. 產出改善： 任務週期、驗收通過率、缺陷率及交付量。
3. 可實現的效益： 真正減少的返工、提早交付的價值，以及釋放後實際投入其他工作的工程產能。

可以先用下列公式建立估算：

\\[ \text{淨效益} = \text{可實現效益} - \text{AI 總投入成本} \\]

\\[ \text{ROI} = \frac{\text{淨效益}}{\text{AI 總投入成本}}\times100\\% \\]

例如，假設一個月的 AI 總投入為 NT$100,000，經過實際驗證的效益為 NT$160,000，則淨效益為 NT$60,000，ROI 為 60%。

但「節省 100 小時」不代表公司一定省下 100 小時的薪資。若工程師將時間用於其他重要工作，應將其視為釋放的研發產能，而不是直接宣稱現金成本已下降。DORA 的 AI 開發 ROI 研究也特別提醒，AI 導入的初期學習成本與長期效益應分開評估。

[image](https://www.google.com/s2/favicons?domain=https://cloud.google.com\&sz=32)

Google Cloud

+1



## 六、建議的 90 天導入計畫

### 第 1–30 天

建立基礎治理

- 盤點所有 AI 席次、方案及費用。
- 建立員工、團隊、專案與成本中心對照。
- 訂定 AI 使用、資料存取及權限規則。
- 選定一至兩個研發團隊作為試點。

### 第 31–60 天

建立使用量與產出關聯

- 串接可取得的 AI 使用量、帳單與 Git／CI 資料。
- 導入任務編號及成本歸屬。
- 建立主管儀表板與異常預警。
- 記錄基準期的任務週期、缺陷及返工情況。

### 第 61–90 天

驗證效益並擴大部署

- 比較導入前後的成本、品質及交付速度。
- 分析高成本、低成功率的 Agent 工作流程。
- 調整模型、席次及任務分配策略。
- 根據試點成果決定擴大範圍與預算。

## 七、如果要把它做成企業內部管理系統

依照企業常見的研發架構，我會建議以以下方式實作，而不是一開始就建置複雜的 AI 監控平台。

| 模組                     | 主要功能               | 可整合的系統                     |
| ---------------------- | ------------------ | -------------------------- |
| AI Asset Registry      | 帳號、方案、模型、權限及負責人    | IAM、AI 服務商管理 API           |
| Usage & Cost Collector | 使用量、帳單、費用歸屬及預算     | Usage API、帳單、API Gateway   |
| Work Item Linker       | 關聯任務、專案、Agent 工作階段 | Jira、Redmine、GitHub Issues |
| Engineering Metrics    | PR、測試、缺陷、部署及交付週期   | GitHub、GitLab、CI/CD        |
| Governance & Audit     | 政策、權限、風險事件及核准紀錄    | IAM、SIEM、稽核系統              |
| Management Dashboard   | 部門、專案、人員、成本與效益報表   | BI 或自建 Web UI              |

建議採用以下基本資料流：

- 收集層： API、Webhook、排程同步及帳單匯入。
- 資料層： PostgreSQL 儲存人員、專案、工作階段、成本及成果關聯。
- 分析層： 計算席次利用率、每項有效產出成本、品質及 ROI。
- 呈現層： 提供主管、財務、IT 與資安不同權限的管理介面。

若企業使用多家 AI Agent 產品，應優先建立統一資料模型與成本歸屬機制；如果只使用單一服務商，則可先利用該服務商原生的管理及稽核功能，再補足其無法提供的研發成果資料。

## 八、我會優先確認的一件事

要決定這套制度應該怎麼落地，最重要的是確認企業購買的是哪一種 AI Agent Team 方案，因為各產品能提供的管理 API、使用量、帳單與執行紀錄差異很大。

1\. 目前購買或計畫購買哪一類方案？

OpenAI ChatGPT Business／Enterprise、Codex

Anthropic Claude Team／Enterprise、Claude Code

GitHub Copilot Business／Enterprise

多家混用，例如 Codex、Claude Code、GitHub Copilot

自建 Agent 平台或其他產品

2\. 研發團隊規模

1–10 人

11–20 人

21–50 人

51 人以上

3\. 最優先想解決的問題

帳號使用率與使用管理

AI 成本及預算控制

AI 產出的研發績效與品質

完整管理平台：使用、成本、產出及 ROI

4\. 目前使用的專案管理系統

Redmine

Jira

GitHub Projects／Issues

其他或尚未統一

依上述條件規劃管理方案

這些條件確認後，就可以進一步把上面的管理架構細化成真正可執行的方案，包括資料庫 Schema、API 串接清單、管理儀表板欄位、KPI 定義，以及第一版 MVP 的開發範圍。


# 企業該如何去監控這些不同Agent(Codex, Claude, Gemini, Copilot 訂閱戶, 非使用API)的使用資訊呢?

這正是企業導入多種 AI Agent 後，最容易遇到的管理難題。

假設企業同時購買了 Codex、Claude Code、Gemini、GitHub Copilot 的個人或團隊訂閱，員工直接透過 IDE、桌面程式或網頁使用，並沒有經過企業自己的 API Gateway，那麼原本設計的 AI Work Ledger 就不能只依賴 API 用量紀錄。

我的建議是：建立一個跨平台的 AI Agent 使用監控層，分別從各服務商的管理介面、企業端開發工具及研發成果系統取得資料，再統一到同一套管理平台。

但有一個必須先說清楚的限制：

> 企業通常可以集中管理帳號、席次與部分使用統計，但不代表能取得每一次對話、每個 Agent 執行工作階段、每次模型推論的完整 Token 數、成本及產出。

這些能力取決於服務商、訂閱方案、管理權限，以及產品是否提供相應的管理 API。不能因為四個工具都是 AI Agent，就假設它們有相同的監控能力。

## 一、先看四家服務商目前能提供什麼

截至 2026 年 10 月，官方文件顯示，四家產品的管理能力已經不完全相同。以下是企業建立監控平台時可以優先利用的官方資料來源。

[OpenAI Codex 重磅登场：开启“AI代理指挥中心”时代 薅羊毛！限时免费体验！](https://images.openai.com/static-rsc-4/MsrLz9aU2xpW-JPeX7SsnM5o9MC1AIAK5tm12gQUD3hBnNwoMcbCO6shODK1uhgr_IAmgVH7eUN3aGogtvENwe1b0FqyIMBiBct9lpOwCY6cwzUameeW-vgzje-gpopgM7DhDhzoKk79akOgEyVw4PcxIdDegrXGJl6h4e30uPQ?purpose=inline)

## 1. OpenAI Codex

可取得官方管理分析

適用情境：企業管理的 ChatGPT Enterprise／Edu 等具備相應管理分析功能的工作區。

OpenAI 的企業管理中心已提供 ChatGPT 與 Codex 使用量、信用額度消耗、使用者及模型等分析；符合資格的工作區也有統一 Cost API 可供進一步整合。部分分析支援匯出及依群組檢視。

[image](https://www.google.com/s2/favicons?domain=https://openai.com\&sz=32)

OpenAI

+1



可以做： 席次與使用者管理、可用範圍內的使用量分析、成本趨勢及使用者排行。

注意： 這不代表每個 Codex 訂閱都能取得相同資料。個人訂閱與企業工作區的管理能力不同，且工作區分析權限也可能需要另外設定。

[OpenAI 官方管理中心文件](https://help.openai.com/en/articles/12289294-global-admin-console-guide?utm_source=chatgpt.com)

[Claude](https://images.openai.com/static-rsc-4/cLHBfiXuOV35_PSb5wC1jXivsAXbOR_8j6QIuMUVJNmHhvqDTZSAjip3DZXEZE8rrigO3zrBPXPTm3OPFqtXG1oYbfxtfR2epfKwRiaR-r0auw26KWwnnPiRgtOfu6qqeScD6KjrINNkb8STcXPBIHcixXdk1xpiKuwC8UdBT_8?purpose=inline)

## 2. Claude Code

Team／Enterprise 有官方分析

適用情境：企業管理的 Claude Team／Enterprise 組織。

Anthropic 提供 Claude Code 使用分析，以及適用於特定組織的 Analytics API。官方分析資料涵蓋每日彙總的使用及生產力指標，例如工作階段、程式碼增減、提交、PR、部分工具使用統計、Token 與估算成本。實際可見欄位依方案及介面而異。

[image](https://www.google.com/s2/favicons?domain=https://support.claude.com\&sz=32)

Claude Help Center

+1



可以做： 將官方彙總分析同步到企業資料庫，搭配 Git 成果資料建立開發效益報表。

注意： 個人帳號無法直接使用組織級 Claude Code Analytics Admin API。Team 與 Enterprise 的權限也不完全相同。

[Claude Code Analytics API 官方文件](https://platform.claude.com/docs/en/manage-claude/claude-code-analytics-api?utm_source=chatgpt.com)

[Gemini – Google’s AI Assistant for Smart Conversations & Productivity – Daidu.ai](https://images.openai.com/static-rsc-4/ptJvxAnbpHSz9oKwhiZCWU9MTvmPl997rGrZd4wqTgvg18xJPt8X3ASwCANnmkTN4cvnMJqTW5csYg-Wx_SyU_pL6waVf_YLfxdwlsLklzd2H22udrktQ6oVGaeLOvjKRl8y4lJCZGtYV2I-4GwcwBjAGawfKX-wZYbv6TzRORU?purpose=inline)

## 3. Gemini

Workspace 管理報表

適用情境：由公司管理的 Google Workspace 與具備對應報表的授權。

Google Workspace Admin Console 的 Gemini 報表可依組織單位、群組、使用者及應用程式檢視使用情況，包括活躍使用者、功能使用次數、聊天訊息數及部分使用限制資訊，也能匯出報表。

[image](https://www.google.com/s2/favicons?domain=https://knowledge.workspace.google.com\&sz=32)

Google Workspace Help

+1



可以做： 管理 Gemini 在 Workspace 應用程式中的採用率與使用情況。

注意： Gemini for Workspace 的報表不等同於 Gemini CLI 或所有第三方 IDE Agent 的完整執行遙測。若工程師用個人 Google 帳號或個人訂閱，企業未必有組織級報表權限。

[Google 官方 Gemini 使用報表文件](https://knowledge.workspace.google.com/admin/generative-ai/review-gemini-usage-in-your-organization?utm_source=chatgpt.com)

[GitHub Copilot 2026年4月版：Agent Mode・CLI・SDK・料金改定を完全整理【最新ガイド】 | ぽんずテックブログ](https://images.openai.com/static-rsc-4/6sseGnkawGdp-lmsNzZUkgvACCjQ9qu9ABh-447jjGniTUOKd7bpgb0y6T_vm4J5n-j3uOXKPG69r3uCzbigH-mIuzO3qV2e9tEKjL-pvqoQCnDPxqLUoo_rltRJ3xPfdIyb609z6UMupCiBPRs7alWgGlPBPjocKXOiU16sapc?purpose=inline)

## 4. GitHub Copilot

官方使用指標 API

適用情境：Copilot Business／Enterprise 組織。

GitHub 官方提供 Copilot 使用指標 API，可取得涵蓋程式碼補全、聊天與 Agent 模式的使用遙測，依方案及權限可進一步查看使用者、IDE、語言、模型及 Repository 層級的部分資料；席次管理 API 則用於授權與最後活動等資訊。

[image](https://www.google.com/s2/favicons?domain=https://docs.github.com\&sz=32)

GitHub Docs

+2



可以做： 定期同步使用指標、席次分配及使用者活動，與 GitHub PR、Issue 和 CI/CD 資料交叉分析。

注意： 必須確認組織已啟用相應的使用指標政策與權限。不同 API 的資料口徑不一定相同。

[GitHub Copilot 使用指標 API 文件](https://docs.github.com/en/rest/copilot/copilot-usage-metrics?utm_source=chatgpt.com)

以上四者當中，Copilot 與 Claude Code 的官方使用指標 API，以及 OpenAI 企業管理分析，都值得優先研究。Gemini 則需要先確認公司採用的是 Google Workspace 報表涵蓋的產品，而不是僅有個人版 Gemini 訂閱。

## 二、如果員工各自訂閱，企業沒有統一管理帳號，怎麼辦？

這是最關鍵的分界點。應該先把企業內的使用者分成兩種情況：

## 情況 A：公司統一採購、統一管理

- 透過公司網域與企業工作區管理成員。
- 取得服務商原生的使用報表及可用 API。
- 將不同平台的資料匯入統一管理中心。
- 由 IT 管理員負責授權、離職停用與稽核。

這是最容易建立自動化監控的方式。

## 情況 B：員工各自訂閱、各自登入

- 公司可能看不到個人帳號的管理報表。
- 沒有企業管理 API 權限時，不能只靠員工的 Email 網域取得使用量。
- 需改由公司管理的開發環境、任務流程及 Git 成果紀錄補足。
- 若有必要取得完整的組織級使用量，應評估改成企業管理方案。

這種情況仍然可以監控部分活動與研發成果，但不能保證取得每個 Agent 的完整內部使用紀錄。

## 三、無法從服務商取得資料時，能不能從工程師電腦監控？

可以，但應採用明確、透明且範圍有限的端點遙測方式，而不是嘗試攔截 AI 對話或破解訂閱服務。

我建議分成三個層次。

第一層：端點使用遙測

可自行建置

在公司管理的開發電腦或開發環境中，蒐集經核准的 Agent 啟動、工作階段時間、工具版本、專案目錄與使用狀態。

限制：程式啟動不代表實際完成了 AI 推論，也不能直接換算成 Token 或模型成本。

第二層：研發成果遙測

優先實施

從 Git、PR、CI/CD、測試報告及 Redmine／Jira 等專案管理系統，記錄任務完成與品質。

限制：一般 Git 紀錄無法單獨證明某段程式碼由 AI 產生，也無法精確歸因到某個模型。

第三層：任務工作紀錄

透過 IDE 外掛、內部任務入口或輕量工作紀錄工具，讓工程師將 Agent 工作階段關聯到 `work_item_id`。

例如：任務 DEV-1234 使用 Claude Code 協助修改 API，最終關聯到 PR #582 與測試結果。

### 不建議採用的監控方法

- 全面側錄員工螢幕或攔截所有 AI 對話內容。
- 從本機 Cookie、登入 Token 或瀏覽器內部資料推取帳號用量。
- 未經授權攔截 HTTPS 流量，試圖還原服務商內部的模型呼叫。
- 把 Agent 啟動次數、程式碼行數直接當成生產力 KPI。

這些方法不是可靠的統一監控機制，還可能造成資安、隱私、合約及勞動管理問題。企業應明確告知員工蒐集目的、資料範圍、保存期限及存取權限。

## 四、我會如何設計真正可用的跨平台監控系統？

考慮到企業可能使用 Codex、Claude Code、Gemini CLI／IDE 工具與 Copilot，我會建立一個多來源資料收集器 + 統一事件模型，而不是強迫所有 Agent 走同一個 API Gateway。

```mermaid
flowchart LR
    subgraph SRC["資料來源"]
        A1["Codex 官方管理報表/API"]
        A2["Claude Code 官方分析/API"]
        A3["Gemini Workspace 報表"]
        A4["Copilot 使用指標 API"]
        A5["公司開發環境端點遙測"]
        A6["Git / PR / CI/CD / Redmine"]
    end

    B["資料收集與標準化"]
    C[("PostgreSQL<br/>AI Work Ledger")]

    A1 --> B
    A2 --> B
    A3 --> B
    A4 --> B
    A5 --> B
    A6 --> B
    B --> C

    C --> D1["成本與使用分析"]
    C --> D2["研發品質與效益分析"]
    C --> D3["權限、稽核與異常告警"]

    D1 --> E["企業 AI 管理儀表板"]
    D2 --> E
    D3 --> E
```

資料模型至少要有五張核心資料表：

| 資料表                   | 主要用途                |
| --------------------- | ------------------- |
| `ai_accounts`         | 人員、服務商、訂閱方案、席次與有效期間 |
| `ai_usage_events`     | 各來源可取得的使用事件、工作階段及統計 |
| `ai_cost_records`     | 訂閱費、額外用量費及成本分攤      |
| `ai_work_items`       | 研發任務、專案、負責人與驗收狀態    |
| `ai_delivery_metrics` | PR、測試、缺陷、部署與交付結果    |

每筆使用紀錄還要標記來源與可信度，例如：

- `source_type = vendor_api`：服務商官方 API。
- `source_type = vendor_export`：官方報表匯出。
- `source_type = endpoint_telemetry`：公司端點遙測。
- `source_type = self_reported`：工程師自行關聯的任務紀錄。

這樣管理層才不會把「官方實際用量」和「端點推估活動」混在一起。

## 五、如果企業要真正管控成本，還有一個現實問題

固定月費訂閱與按用量計費的 API，不應使用相同的成本計算邏輯。

假設企業每月支付：

- Codex 訂閱費：NT$30,000
- Claude Code 訂閱費：NT$40,000
- Gemini 訂閱費：NT$20,000
- Copilot 訂閱費：NT$25,000

每月固定支出共 NT$115,000。這些數字僅為示例。

若沒有額外用量費，員工多使用一次 Agent，並不一定會增加當月帳單。因此，企業應同時管理：

1. 實際支出： 帳單上的訂閱與額外費用。
2. 席次利用率： 已購買的席次有多少真正被使用。
3. 單位產出成本： 每個驗收通過的任務，分攤多少訂閱與執行成本。
4. 產能效益： 是否縮短交付時間、減少返工或提升品質。

例如，可將每月訂閱費依有效席次、實際活躍使用者或事先約定的成本中心分攤；再將分攤成本與驗收通過的任務關聯。這樣即使拿不到每次推論的 Token 數，仍然能做有意義的 FinOps 分析。

## 六、我的具體建議

我會採用「官方資料優先、公司端遙測補足、研發成果交叉驗證」的三層策略。

第一階段，先將四家官方能提供的報表及 API 接起來；第二階段，對無法取得的 Agent 使用資訊，以公司管理的開發環境與任務關聯補足；第三階段，再將所有資料與 Redmine／Git／CI/CD 串接，分析有效產出成本。

這裡我想再確認一個會直接影響架構的問題：

你們企業目前的 Codex、Claude、Gemini、Copilot 帳號，是由公司統一購買並由管理員管理，還是工程師各自用自己的帳號訂閱？

這個差異會決定監控系統能否直接使用官方管理 API，以及需要自行開發多少端點遙測功能。
