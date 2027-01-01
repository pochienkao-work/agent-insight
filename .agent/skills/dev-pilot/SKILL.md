---
name: dev-pilot
description: 開發任務導航員，提供兩種運作模式：quick（輕量單次執行，針對範圍明確、影響有限的小型開發任務直接分析並套用，執行後於 quick-logs/log-<YYYYMMDD>.md 追加一行摘要紀錄，不建立獨立計畫檔案）與 plan/modify/execute/diagnose（完整生命週期，將複雜任務分解為可逐步確認的實作計畫，以 .runtime/dev-pilot/<PLAN-NAME>/plan.md 管理步驟、產出與狀態）。程式碼審查請改用獨立的 code-reviewer SKILL。
version: 1.3.0
updated: 2026-09-13
triggers:
  - "dev-pilot"
  - "/dev-pilot"
  - "建立開發計畫"
  - "逐步執行計畫"
---

# dev-pilot：開發任務導航員

`dev-pilot` 提供兩種運作模式：`quick`（輕量單次執行，適合範圍明確、影響有限、可一次做完的小型開發任務）與 `plan`/`modify`/`execute`/`diagnose`（完整生命週期，將複雜任務拆成可確認、可執行、可追蹤的計畫）。完整模式的核心文件是 `.runtime/dev-pilot/<PLAN-NAME>/plan.md`。

若需要完整範例、互動示範或詳細格式，讀取同目錄的 `README.md`；`SKILL.md` 只定義執行時必須遵守的規則。

**SKILL 版本**：`v1.3.0`（更新日期：2026-09-13）。版本號與更新日期為本檔案 frontmatter 的 `version` / `updated` 欄位，任何修改都必須依〈版本與備份機制〉更新，不得只改內容不改版本。

## 指令

```
/dev-pilot help [quick|plan|modify|execute|diagnose]
/dev-pilot quick <任務描述>
/dev-pilot plan <任務描述>
/dev-pilot modify <PLAN-NAME> <修改描述>
/dev-pilot execute <PLAN-NAME> [auto|manual]
/dev-pilot diagnose <PLAN-NAME> [step-NNN]
```

| 子指令 | 目的 |
|--------|------|
| `help` | 顯示語法、參數與典型流程摘要 |
| `quick` | 輕量單次開發：分析任務描述，列出實作方式並直接套用，不建立獨立計畫檔案，僅於 `quick-logs/log-<YYYYMMDD>.md` 追加一行摘要 |
| `plan` | 建立可確認的實作計畫 |
| `modify` | 依使用者描述調整既有計畫 |
| `execute` | 按計畫逐步執行，支援 `manual` 與 `auto` |
| `diagnose` | 分析執行失敗、品質落差或依賴問題 |

程式碼審查（code review）已抽離為獨立的 `code-reviewer` SKILL，`dev-pilot` 本身不再提供 `review` 子指令。計畫執行完成後如需審查 `sw-developer` 產出的程式碼是否符合規範，另外呼叫 `/code-reviewer run <PLAN-NAME>`，詳見〈與 code-reviewer 的銜接〉。

## 共同規則

- `quick` 模式的分析與套用一律直接在原始程式碼進行；除〈`quick` 輕量紀錄〉所述的 `quick-logs/log-<YYYYMMDD>.md` 之外，不另外寫入 `.runtime/dev-pilot/<PLAN-NAME>/` 底下的計畫或產出檔案。
- 所有主要工作文件存放於 `.runtime/dev-pilot/<PLAN-NAME>/`。
- 不要把最終規格、對外文件或交付報告混入 plan 工作目錄；若任務需要最終輸出，放到使用者指定位置，否則放 `.project/output/`。
- 讀取或修改計畫前，先確認 `.runtime/dev-pilot/<PLAN-NAME>/plan.md` 存在。
- 不得臆測計畫狀態、步驟輸出或測試結果；必須基於實際讀取的檔案與命令輸出。
- 步驟狀態變更必須即時寫回 `plan.md`，不得等整批完成後才更新。
- 狀態寫入優先：任何步驟狀態變更（尤其改為 `🔄 running`）必須作為獨立動作立即完成，不得與該步驟的實際工作內容打包在同一次操作後才一併寫入。目的是即使執行到一半被中斷（例如額度用盡），至少狀態本身仍可信。
- 一致性自檢：每次呼叫 `execute` 時，第一個動作必須是掃描 `plan.md` 全部步驟狀態，並比對 `.runtime/dev-pilot/<PLAN-NAME>/` 目錄下實際存在的 `step-*-output.md` 清單，確認狀態與產出是否一致。若發現狀態顯示 `🔄 running` 或 `✅ done` 但對應 output 檔缺失或明顯不完整，視為疑似中斷，必須優先依〈執行續跑判定〉處理，不得略過直接繼續執行。
- 允許的步驟狀態符號：`⬜ not_started`、`🔄 running`、`✅ done`、`❌ failed`、`⏸ interrupted`（偵測到疑似中斷、尚未確認實際進度時使用）。
- 若遇到使用者要求與 `plan.md` 狀態衝突，以保護既有成果為優先，說明風險後再處理。

## DB schema 變更提醒

任何模式（`quick` 或 `plan`/`execute` 的步驟）涉及資料庫 schema 變更（新增/修改/刪除資料表、欄位、索引，或新增 migration 檔案）時，一律適用以下規則，不因是輕量的 `quick` 任務而省略：

- **建立 migration 檔案不等於變更已完成**。若專案使用 Alembic（或其他 migration 工具）管理 schema，「新增/修改程式碼裡的 model 定義並產生 migration 檔案」與「把該 migration 實際套用到目標環境的資料庫」是兩個必須分開確認的動作；只完成前者時，程式碼與目標環境的實際資料庫結構會不同步，可能導致查詢該資料表的所有功能全面失敗（例如新增欄位但未套用 migration，任何 SELECT 該資料表都會因欄位不存在而報錯）。
- **必須明確告知套用狀態，不得略過**：
  - 若當次執行已將 migration 實際套用到目標環境（例如已執行 `alembic upgrade head` 並以查詢實際資料表結構或重新執行原查詢確認成功），需在摘要／Output 中註明「已套用至 <目標環境>」與驗證方式。
  - 若當次執行**只建立/修改了 migration 檔案，尚未套用**（例如目標環境是正式環境、需要使用者另行授權執行、或當次任務範圍本就不包含套用），必須明確標示「migration 已建立但尚未套用到 <目標環境>」，列為殘留風險或待辦事項，並提醒使用者需另行執行套用（如 `alembic upgrade head`），不得只字未提或讓使用者誤以為變更已全部完成。
- **`quick` 模式**：風險摘要（見〈`quick`〉步驟 3）與最終總結（步驟 6）都必須包含上述套用狀態的提醒；`quick-logs` 該筆紀錄的「驗證」欄位需一併註明，例如「驗證缺口：migration 已建立但尚未套用到正式環境，需另行執行 `alembic upgrade head`」。
- **`plan`/`execute` 模式**：規劃步驟時，DB schema 變更相關步驟的 Instructions 必須明確包含「確認/套用 migration 到目標環境」的子任務或獨立步驟，不能以「建立 migration 檔案」作為該步驟完成的唯一依據；對應的 `step-<NNN>-output.md` 需記錄 migration 是否已套用、套用到哪個環境、驗證方式（例如比對 `alembic current` 與 `alembic heads` 是否一致）。若因權限或風險考量（例如正式環境需使用者親自執行）而當次無法套用，須在 Output 與 `summary.md` 中列為明確的殘留風險，不得標示該步驟為 `✅ done` 卻略過此提醒。

## 時間戳

任何需要填寫時間或產生含時間的檔名時，必須先執行 PowerShell 取得真實系統時間，不得自行推估。

```powershell
Get-Date -Format "yyyy-MM-dd HH:mm"
Get-Date -Format "yyyyMMdd-HHmm"
```

使用情境包含：

- `plan.md` 的建立時間、最後更新、步驟開始/完成時間
- `diagnose-<step|all>-<YYYYMMDD-HHmm>.md`
- `quick-logs/log-<YYYYMMDD>.md` 檔名，以及每一行紀錄的時間戳（`HH:mm`）

## 目錄結構

```text
.runtime/dev-pilot/
  quick-logs/                    # quick 模式的輕量紀錄
    log-<YYYYMMDD>.md            # 每次 quick 執行後追加一行摘要，見〈`quick` 輕量紀錄〉
  <PLAN-NAME>/                   # plan/execute 模式
    plan.md
    step-001-output.md
    step-002-output.md
    summary.md
    diagnose-<step|all>-<YYYYMMDD-HHmm>.md
```

`quick` 模式不建立 `<PLAN-NAME>/` 目錄下的任何檔案，僅會於 `quick-logs/` 底下追加寫入 `log-<YYYYMMDD>.md`。

## `quick`（輕量單次開發）

參數：`<任務描述>`（要新增或調整的功能、設定或程式碼範圍描述）

適合範圍明確、影響有限、可以一次做完的小型開發任務（小段程式碼新增/調整、設定變更、單一檔案或少數幾個檔案內的小功能修改）；不適合需要拆成多步驟、跨多個開發領域、或需要先確認風險與方案再動手的任務——這類任務仍應改用 `plan`/`execute`。

必要流程：

1. 界定範圍：依任務描述判斷需異動的檔案／模組，實際讀取相關程式碼。找不到明確範圍時，向使用者詢問要異動哪些檔案，不得臆測。
2. 分析現況，列出具體實作方式：要新增/修改什麼、涉及哪些檔案，附上依據（現有程式碼片段、行號）。
3. 若改動範圍較大、影響多個模組，或含風險項目（例如共用元件、對外介面、資料結構變更），先摘要說明重點與風險再詢問是否套用，不得未經摘要說明就直接大量修改。涉及 DB schema 變更時，依〈DB schema 變更提醒〉一併說明 migration 是否需要／是否已套用到目標環境。執行中發現範圍或風險超出預期、需要拆成多步驟時，應停下並建議改用 `plan`。
4. 依任務涉及的程式碼類型指派角色直接修改程式碼（見〈Agent 指派〉）：一般程式碼 `sw-developer`，LLM/Agent 相關 `llm-developer`，雲端整合/外部服務 `cloud-developer`；同一次 `quick` 涉及多種類型時可分工執行，不必侷限單一角色。
5. 套用修改後，執行可用的驗證手段（相關測試、build、lint），確認符合預期；無法執行時明確告知為驗證缺口。
6. 簡短總結修改了哪些檔案、各檔案修改摘要、驗證結果與殘留風險；涉及 DB schema 變更時，依〈DB schema 變更提醒〉明確標示 migration 是否已套用到目標環境，未套用時列為殘留風險。
7. 依〈`quick` 輕量紀錄〉，將本次執行摘要追加寫入 `.runtime/dev-pilot/quick-logs/log-<YYYYMMDD>.md`。此步驟為必要動作，不可因「只是小修改」而省略。

`quick` 模式的限制：

- 不建立 `.runtime/dev-pilot/<PLAN-NAME>/` 底下完整的計畫／產出檔案結構（`plan.md`、`step-*-output.md`、`summary.md` 等一律不產生），只在對話中回報詳細結果，並於 `quick-logs/log-<YYYYMMDD>.md` 留一行摘要紀錄。
- 不適合大範圍、跨多個開發領域或有相依風險的任務；執行中發現範圍或風險超出預期時，應停下並建議改用 `plan`。
- 若發現任務本質是修復既有 bug，應改用 `/debugger`；若本質是不改變外部行為的結構調整，應改用 `/refactor quick`；`quick` 只處理小型「新增／調整功能」類開發任務，不吸收這兩類任務。

### `quick` 輕量紀錄

`quick` 模式不建立完整的計畫／產出檔案，但每次執行完成後（無論是否套用修改，只要完成過步驟 1-6 的分析與回報）都必須在輕量 log 檔追加一行紀錄，作為「有做過什麼修改」的最低限度存證，方便日後查核。

- **檔案路徑**：`.runtime/dev-pilot/quick-logs/log-<YYYYMMDD>.md`，`<YYYYMMDD>` 為執行當下的日期（依〈時間戳〉取得真實系統時間，不得自行推估）；同一天內多次 `quick` 執行共用同一份檔案。`quick-logs/` 目錄不存在時須先建立。
- **寫入方式**：只追加（append），不覆寫、不刪除既有內容。檔案不存在時，先建立並寫入標題列 `# dev-pilot quick 輕量紀錄 <YYYY-MM-DD>`，再追加當次紀錄。每筆紀錄之間須以一個空行分隔，不得緊接著寫在前一筆紀錄的下一行，方便日後逐筆查閱。
- **每筆紀錄格式**：每筆紀錄為一個多行區塊，欄位固定為「時間、問題描述、執行範圍、修改檔案、驗證、摘要」：

  ```
  - 時間: HH:mm
    問題描述: <使用者下達的原始任務描述或問題陳述，保留使用者原意，不過度改寫>
    執行範圍: <依步驟 1 分析後實際判斷需異動的檔案／模組>
    修改檔案: <file1, file2, ...；未實際套用修改時填「無」>
    驗證: <通過 / 驗證缺口：原因>
    摘要: <一句話說明改了什麼、為什麼>
  ```

- **範例**：

  ```
  - 時間: 15:10
    問題描述: /healthz 回應需要加入 version 欄位，方便前端判斷目前部署版本
    執行範圍: apps/agent-platform/api/routers/health.py
    修改檔案: health.py
    驗證: 通過（pytest tests/test_health.py）
    摘要: /healthz 回應加入 version 欄位
  ```

- 這份紀錄只是最低限度的「時間＋問題描述＋執行範圍＋結果」存證，不是實作計畫或執行摘要；若使用者需要更完整的步驟拆解、進度追蹤或執行報告，應改用 `plan`/`execute`，不要試圖把 `quick-logs/log-<YYYYMMDD>.md` 當成 `plan.md`／`summary.md` 的替代品。

## `plan`

建立 `.runtime/dev-pilot/<PLAN-NAME>/plan.md`。

必要流程：

1. 分析任務目標、範圍、成功條件、風險與可驗證交付物。
2. 拆成 3 到 10 個步驟；每步驟包含 `ID`、名稱、Agent、模式、依賴、狀態、Instructions、Output。若預期某步驟需要大量檔案異動、長時間執行或高 token 消耗（大型重構、大量測試撰寫等），應拆成更小的子步驟，讓每個步驟可在合理範圍內完整交付一次可驗證產出，縮小中途中斷造成的損失範圍。涉及 DB schema 變更的步驟，依〈DB schema 變更提醒〉規劃「套用 migration 到目標環境」的子任務或獨立步驟。
3. 計畫名稱預設為 `<主題縮寫>-<YYYYMMDD>`；使用者指定名稱時優先使用。
4. 寫入 `plan.md` 後，向使用者展示摘要並等待確認；不得自動進入 `execute`。

最低必要欄位：

- `Plan Name`
- `目標`
- `建立時間`
- `最後更新`
- `整體狀態`
- 步驟清單
- 每步驟的 Instructions 與 Output 區塊

## `modify`

調整既有 `.runtime/dev-pilot/<PLAN-NAME>/plan.md`。

必要流程：

1. 讀取現有 `plan.md`，掌握已完成、進行中、待執行與失敗步驟。
2. 檢查是否有對應的 code-reviewer 報告：掃描 `.runtime/code-reviewer/<PLAN-NAME>/` 目錄下的 `report-*.md`。
   - **若存在**：取檔名時間戳最新的一份，讀取其 Findings／Coverage And Risks 內容，以此作為本次調整的主要依據——依 findings 的嚴重度規劃對應的步驟調整或新增修正步驟，不得略過任何列為 CONFIRMED 或高嚴重度的 finding。使用者若同時提供修改描述，兩者一併納入，但 report 內容優先於臆測；變更摘要中需註明依據的是哪一份 report（檔名）與對應到哪幾項 finding。
   - **若不存在**：依使用者提供的修改描述調整計畫，新增或調整的步驟指派 `sw-developer` 執行對應修正。
3. 產出「修改前 → 修改後」變更摘要。
4. 等待使用者確認後才寫回 `plan.md`。
5. 寫回時更新「最後更新」時間。

保護規則：

- `✅ done` 步驟不得直接修改；若使用者堅持，先說明風險並請求二次確認。
- `🔄 running` 步驟修改前必須提示可能造成狀態不一致。
- 移除或插入步驟時，必須同步檢查並修正依賴關係，不能留下不存在的依賴。

可修改內容包含：新增/移除步驟、修改 Instructions、更換 Agent、調整依賴、切換 `sequential` / `parallel`、更新整體目標。

## `execute`

按 `plan.md` 執行未完成步驟。

參數：

- `manual`：預設。每個步驟完成後暫停，詢問繼續、重試、略過或中止。
- `auto`：每個步驟完成後自動進入下一步；失敗時仍必須暫停。

必要流程：

1. 讀取 `plan.md`，列出待執行步驟、依賴與模式；依〈共同規則〉先做一致性自檢。
2. 每步驟開始前，將狀態更新為 `🔄 running` 並記錄開始時間；此寫入必須先落地，才能開始該步驟的實際工作。
3. 以該步驟指定的 Agent 角色視角執行，完整遵守 Instructions。步驟內部若含多個子任務，完成一個子任務即追加寫入 `step-<NNN>-output.md`，不等整個步驟結束才一次寫入，確保中途中斷時仍可從 output 檔看出實際完成進度。
4. 步驟完成後：
   - 將詳細產出寫入 `.runtime/dev-pilot/<PLAN-NAME>/step-<NNN>-output.md`；涉及 DB schema 變更的步驟，依〈DB schema 變更提醒〉記錄 migration 套用狀態，未套用不得標示為 `✅ done`。
   - 更新 `plan.md` 的 Output、狀態與完成時間
5. 所有步驟完成後，更新整體狀態並產出 `summary.md`；若有 DB schema 變更但 migration 尚未套用到目標環境，須在 `summary.md` 中列為明確的殘留風險。

執行約束：

- `sequential` 步驟必須等待所有依賴步驟 `✅ done`。
- `parallel` 且無未完成依賴的步驟，可以在同一輪一次性觸發。
- 任何步驟失敗都要記錄原因，狀態標為 `❌ failed`，並暫停等待使用者決策。
- `auto` 模式仍要在每步驟開始前簡短回報目前步驟，保持透明度。

### 執行續跑判定

讀取 `plan.md` 時，若發現整體狀態或任一步驟狀態為 `🔄 running`，且無法確認這是「本次呼叫正在進行中」的延續（例如是新一輪對話重新呼叫 `execute`），視為疑似中斷，必須：

1. 檢查該步驟對應的 `step-<NNN>-output.md` 是否存在、內容是否完整（是否對得上 Instructions 預期的產出）。
2. 若缺失或明顯不完整，將該步驟狀態改為 `⏸ interrupted`，並在 plan.md 該步驟下方註記偵測到的具體證據（例如「找不到 step-008-output.md」）。
3. 向使用者回報疑似中斷的步驟與證據，並提供選項：重跑該步驟／確認部分產出後接續／標記失敗跳過／呼叫 `diagnose` 進一步分析。
4. 未取得使用者決策前，不得自動視為該步驟仍在執行或已完成而略過，也不得自動繼續執行後續步驟。

## `diagnose`

分析指定步驟或整體計畫的問題，不修改程式碼或計畫內容。

參數：

- `step-NNN`：只診斷指定步驟。
- 省略時：診斷整體計畫，優先看 `❌ failed`、被阻塞、或使用者指出有疑慮的步驟。

必要流程：

1. 讀取 `plan.md`、相關 `step-*-output.md`、必要時讀取 `summary.md`。
2. 比對 Instructions 的預期與 Output 的實際結果。
3. 識別問題類型：執行失敗、產出不完整、邏輯/品質問題、依賴問題、指令不明確。
4. 提出根因分析與至少一個可執行後續行動。
5. 寫入 `.runtime/dev-pilot/<PLAN-NAME>/diagnose-<step|all>-<YYYYMMDD-HHmm>.md`，不覆蓋舊報告。

診斷報告至少包含：

- Plan Name
- 診斷範圍
- 診斷時間
- 問題摘要
- 詳細診斷
- 建議行動與後續指令

## 與 code-reviewer 的銜接

- 程式碼審查（code review）已抽離為獨立的 `code-reviewer` SKILL，不再是 `dev-pilot` 的子指令；`dev-pilot` 不會在計畫執行完成後自動觸發審查。
- 計畫執行完成（或執行中任一時間點）需要審查 `sw-developer` 產出的程式碼是否符合規範時，另外呼叫 `/code-reviewer run <PLAN-NAME>`，`code-reviewer` 會讀取本計畫的 `plan.md`／`step-*-output.md`／`summary.md` 進行審查，產出寫入 `.runtime/code-reviewer/<PLAN-NAME>/report-<YYYYMMDD-HHmm>.md`，不會寫回或修改 `plan.md`。
- 若審查發現需要修正程式碼的問題，回到 `dev-pilot modify` 調整計畫：`modify` 會優先檢查 `.runtime/code-reviewer/<PLAN-NAME>/` 是否存在對應報告，若有則以報告內容（取最新一份）作為調整依據，規劃對應的修正步驟並指派 `sw-developer` 執行；若沒有報告，才退回依使用者提供的修改描述調整，詳見〈`modify`〉一節。

## Agent 指派

優先使用既有 repository skills 對應的角色：

| 角色 | 用途 |
|------|------|
| `sw-expert` | 架構、規格、設計、SDLC 判斷 |
| `sw-developer` | 前後端、DB、測試、程式實作 |
| `qc-qa` | 測試計畫設計、驗證執行、覆蓋率評估、通過/不通過裁定 |
| `llm-expert` | LLM 架構、Agent/RAG 策略 |
| `llm-developer` | LLM provider、prompt、RAG/agent 程式實作 |
| `cloud-expert` | 雲端架構與平台選型 |
| `cloud-developer` | OAuth、雲端 API、部署與外部服務整合 |
| `ag-architect` | 多 Agent 編排與 Agent 系統設計 |
| `corp-cxo` | 企業營運、治理、資安、決策視角 |
| `sw-prod-expert` | B2B 產品規劃與路線圖 |
| `sw-proj-expert` | 專案計畫、時程、成本、風險 |
| `my-openspec-expert` | OpenSpec 需求、規格與變更管理 |

若任務不符合既有角色，可在步驟中自訂角色描述。

## 版本與備份機制

本 SKILL 的版本資訊固定記錄於 `SKILL.md` frontmatter 的 `version`（語意化版本 MAJOR.MINOR.PATCH）與 `updated`（`YYYY-MM-DD`）欄位，是版本的唯一事實來源。此機制適用於定義 SKILL 行為的 `SKILL.md`／`README.md`，不包含 `.runtime/dev-pilot/` 等執行期資料。**任何修改 `SKILL.md` 或 `README.md` 內容之前**，必須依下列順序處理，不可只改內容而略過備份與版本更新：

1. 取得目前系統時間（PowerShell，見〈時間戳〉）。
2. 將修改前的完整 `SKILL.md`、`README.md`（僅備份實際有變動的檔案）複製到 `versions/` 子目錄，檔名格式：
   - `versions/SKILL-v<舊版本號>-<YYYYMMDD>.md`
   - `versions/README-v<舊版本號>-<YYYYMMDD>.md`
   - 已存在同名備份檔時，於檔名加上 `-<HHmm>` 區分，不得覆蓋既有備份。
3. 修改正式檔案內容。
4. 依變更幅度遞增版本號：
   - **PATCH**（如 `1.0.0` → `1.0.1`）：措辭修正、錯字、報告格式微調，不影響指令行為。
   - **MINOR**（如 `1.0.0` → `1.1.0`）：新增或調整流程步驟、新增指令參數、擴充判定基準，但既有指令介面與目錄結構相容。
   - **MAJOR**（如 `1.x.x` → `2.0.0`）：SKILL 名稱、指令介面或 `.runtime/dev-pilot/<PLAN-NAME>/` 目錄結構的重大變更，可能破壞既有使用方式。
5. 更新 `SKILL.md` frontmatter 的 `version` 與 `updated`，並同步更新本檔案標題下方的〈SKILL 版本〉提示行。
6. 於 `CHANGELOG.md` 頂部新增一筆版本紀錄（格式見該檔案），既有歷史紀錄不得刪除或覆寫。
7. 依〈與其他 SKILL 目錄的同步〉，將更新後的 `SKILL.md`、`README.md`、`CHANGELOG.md`、`versions/` 同步複製到其餘四個 Agent 的 skills 目錄，保持五份內容完全一致。

## 與其他 SKILL 目錄的同步

新增或修改本 SKILL 後，皆須將整個 `dev-pilot/` 目錄（`SKILL.md`、`README.md`、`CHANGELOG.md`、`versions/`）同步複製到以下五個目錄，維持內容完全一致（依 `AGENTS.md`〈SKILL的更新〉規則，五個目錄皆須同步，不只使用者當次提及的目錄）：

```
.agent/skills/dev-pilot/
.claude/skills/dev-pilot/
.cline/skills/dev-pilot/
.codex/skills/dev-pilot/
.xyber/skills/dev-pilot/
```

## 溝通

- 回覆使用繁體中文。
- `quick` 套用修改前，若改動範圍較大或含風險項目，先摘要重點與風險再詢問，不可未經說明就直接大量修改。
- 計畫與診斷都要先給高信號摘要，再列細節。
- 執行中要明確說明目前步驟、狀態與下一步。
- 失敗時不要靜默；記錄原因、影響範圍與可選後續行動。
