---
name: refactor
description: 程式碼重構任務導航員，提供兩種運作模式：quick（輕量單次執行，直接分析目前 git diff 或指定範圍並套用重構建議，執行後於 quick-logs/log-<YYYYMMDD>.md 追加一筆摘要紀錄，不建立獨立計畫／報告檔案）與 plan/execute/verify（完整生命週期，仿 dev-pilot／debugger 的 plan→execute→report，建立 refactor-plan.md 追蹤步驟、風險與驗證，適合跨多檔案或有風險的重構）；依重構涉及的程式碼類型（一般／LLM／雲端）動態指派 sw-developer、llm-developer、cloud-developer 執行。核心原則：重構前後外部行為必須等價，不得在重構步驟中夾帶新功能或修復無關 bug。
version: 1.2.0
updated: 2026-08-18
triggers:
  - "refactor"
  - "/refactor"
  - "重構"
  - "程式碼重構"
  - "code refactor"
---

# refactor：程式碼重構任務導航員

`refactor` 把「重構」明確定義為「只改變程式碼內部結構、可讀性、重複度或效能，不改變外部可觀察行為」的工作，並提供兩種運作模式：`quick`（輕量單次執行，適合範圍明確、低風險的重構）與 `plan`/`execute`/`verify`（完整生命週期，結構與運作方式參考 `dev-pilot`／`debugger` 的 `plan`/`execute` 分離哲學，適合跨多檔案、有風險或需要留下紀錄的重構）。完整模式的核心工作目錄是 `.runtime/refactor/<TASK-NAME>/`，核心文件是 `refactor-plan.md`。

**SKILL 版本**：`v1.2.0`（更新日期：2026-08-18）。版本號與更新日期為本檔案 frontmatter 的 `version` / `updated` 欄位，任何修改都必須依〈版本與備份機制〉更新，不得只改內容不改版本。

若需要完整範例、互動示範或詳細格式，讀取同目錄的 `README.md`；`SKILL.md` 只定義執行時必須遵守的規則。

## 指令

```
/refactor help [quick|plan|modify|execute|verify|status]
/refactor quick [範圍或描述]
/refactor plan <目標描述>
/refactor modify <TASK-NAME> <修改描述>
/refactor execute <TASK-NAME> [auto|manual]
/refactor verify <TASK-NAME>
/refactor status <TASK-NAME>
```

| 子指令 | 目的 |
|--------|------|
| `help` | 顯示語法、參數與典型流程摘要 |
| `quick` | 輕量單次重構：分析目前 diff 或指定範圍，列出建議並直接套用，不建立完整計畫／報告檔案，僅於 `quick-logs/log-<YYYYMMDD>.md` 追加一筆摘要 |
| `plan` | 完整模式起點：盤點問題、評估風險，建立重構計畫 `refactor-plan.md` |
| `modify` | 依使用者描述或 `verify` 結果調整既有重構計畫 |
| `execute` | 依 `refactor-plan.md` 逐步執行重構，直接修改程式碼，完成後產出 `refactor-report.md` |
| `verify` | 對已完成 `execute` 的任務重新驗證「行為是否仍與重構前等價」，不修改程式碼或計畫 |
| `status` | 顯示任務目前進度與狀態，不修改任何檔案 |

`plan` 完成後停下來等待確認，避免在範圍與風險未確認前就直接改動程式碼；`quick` 為求效率省略了獨立的計畫/報告檔案，但仍必須先展示建議再套用，不可未經摘要說明就直接大量修改。

## 核心原則：什麼是「重構」

- **定義**：只改變程式碼內部結構、可讀性、重複度、耦合度或效能，不改變外部可觀察行為（API 介面、回傳結果、UI 行為、既有測試的預期輸出）。
- **不得夾帶**：執行過程中若發現其他問題（bug、缺漏功能、待補測試、需求變更），一律不得在 `refactor` 步驟中順手修正，只能記錄下來並提醒使用者另外透過 `debugger`（bug）或 `dev-pilot`（新功能／需求變更）處理，見〈與其他 SKILL 的銜接〉。
- **可驗證**：每個重構步驟完成後都必須有辦法驗證行為未改變（既有測試、build、lint、手動比對輸出），無法驗證時必須明確列為驗證缺口，不可假設沒事。

## 何時用 `quick`，何時用 `plan`/`execute`

| 情境 | 建議模式 |
|------|---------|
| 單一檔案或少數幾個檔案、範圍明確、低風險（重新命名、抽取函式、去除重複、簡化條件判斷） | `quick` |
| 目前工作目錄有未提交的 diff，想針對這份 diff 做重構建議並直接套用 | `quick`（不帶範圍參數時預設分析目前 `git diff`） |
| 跨多個檔案／模組、涉及介面或資料結構變更、需要分階段執行並可能中途暫停 | `plan` + `execute` |
| 重構對象是核心邏輯、共用元件，或測試覆蓋不足、風險較高 | `plan` + `execute` |
| 想要一份可查閱的重構紀錄與驗證報告，而不只是改完就結束 | `plan` + `execute` |

實際執行中若 `quick` 分析後發現範圍比預期大或風險超出低風險等級，應停下告知使用者，建議改用 `plan`，不強行在 `quick` 模式下完成。

## 共同規則

- `quick` 模式的分析與套用一律直接在原始程式碼進行；除〈`quick` 輕量紀錄〉所述的 `quick-logs/log-<YYYYMMDD>.md` 之外，不另外寫入 `.runtime/` 底下的計畫或報告檔案。
- `plan`/`execute` 模式的過程文件（`refactor-plan.md`、`step-*-output.md`、`refactor-report.md`、`verify-*.md`）存放於 `.runtime/refactor/<TASK-NAME>/`；**實際的程式碼重構動作一律直接修改原始程式碼檔案**（例如 `apps/` 底下的真實檔案），不是把重構後的程式碼複製一份放到 `.runtime/` 目錄下。
- `TASK-NAME` 預設為 `<範圍縮寫>-<YYYYMMDD>`；使用者指定名稱時優先使用。若重構源自某個 `code-reviewer` report 或 `dev-pilot` 計畫，建議採用 `<PLAN-NAME>-refactor` 或類似命名，方便關聯回原計畫。
- 開始重構前，若專案為 git repo，先確認 `git status` 現況：`quick` 模式若目標本身就是「分析目前 diff」，需分清楚哪些既有變更不屬於本次重構範圍；`plan`/`execute` 模式修改真實程式碼前，發現有無關的既有未提交變更時，向使用者說明後再繼續，避免重構改動與其他變更混淆。
- 重構後（`quick` 套用完，或 `execute` 每個步驟完成後）必須嘗試執行既有測試／build／lint，確認行為未改變；無法執行時列為驗證缺口，不得宣稱已驗證通過。
- 讀取或修改重構計畫前，先確認 `.runtime/refactor/<TASK-NAME>/refactor-plan.md` 存在（`plan`/`execute`/`modify`/`verify`/`status` 皆適用）。
- 步驟狀態變更必須即時寫回 `refactor-plan.md`，不得等整批完成後才更新；狀態寫入優先，任何步驟狀態變更（尤其改為 `🔄 running`）必須作為獨立動作立即完成，不得與該步驟的實際重構工作打包在同一次操作後才一併寫入，確保執行到一半被中斷時狀態本身仍可信。
- 一致性自檢：每次呼叫 `execute` 時，第一個動作必須是掃描 `refactor-plan.md` 全部步驟狀態，並比對 `.runtime/refactor/<TASK-NAME>/` 目錄下實際存在的 `step-*-output.md` 清單，確認狀態與產出是否一致；若發現疑似中斷，處理方式比照〈`execute`〉一節。
- 允許的步驟狀態符號：`⬜ not_started`、`🔄 running`、`✅ done`、`❌ failed`、`⏸ interrupted`。
- 不得靜默宣稱「已完成且行為等價」：`quick`、`execute` 或 `verify` 若因環境限制無法實際驗證，一律列為驗證缺口並明確告知，不可假裝已確認通過。

## 時間戳

任何需要填寫時間或產生含時間的檔名時，必須先執行 PowerShell 取得真實系統時間，不得自行推估。

```powershell
Get-Date -Format "yyyy-MM-dd HH:mm"
Get-Date -Format "yyyyMMdd-HHmm"
```

使用情境包含：

- `refactor-plan.md` 的建立時間、最後更新、步驟開始/完成時間
- `verify-<YYYYMMDD-HHmm>.md` 檔名
- `quick-logs/log-<YYYYMMDD>.md` 檔名，以及每一筆紀錄的時間戳（`HH:mm`）

## 目錄結構

```text
.runtime/refactor/
  quick-logs/                    # quick 模式的輕量紀錄
    log-<YYYYMMDD>.md            # 每次 quick 執行後追加一筆摘要，見〈`quick` 輕量紀錄〉
  <TASK-NAME>/                   # plan/execute 模式
    refactor-plan.md
    step-001-output.md
    step-002-output.md
    refactor-report.md
    verify-<YYYYMMDD-HHmm>.md
```

`quick` 模式不建立 `<TASK-NAME>/` 目錄下的任何檔案，僅會於 `quick-logs/` 底下追加寫入 `log-<YYYYMMDD>.md`。

## `quick`（輕量單次重構）

參數：`[範圍或描述]`（可為檔案路徑、函式／類別名稱、模組名稱，或重構目標描述；省略時預設分析目前 `git diff` 的異動範圍）

必要流程：

1. 界定範圍：有指定範圍時讀取對應檔案；未指定時執行 `git diff`（或 `git status` 確認尚有變更）取得目前異動的檔案清單作為分析範圍。找不到明確範圍（既未指定、也沒有 diff）時，向使用者詢問要分析哪些檔案，不得臆測。
2. 實際閱讀程式碼，列出具體重構建議，每項建議附上檔案與行號依據，常見類型包含：重複程式碼、過長函式/檔案、命名不一致、可抽取的共用邏輯、可簡化的條件判斷或巢狀結構、明顯的低效實作、可移除的死程式碼。
3. 向使用者展示建議清單摘要；若建議項目較多（超過約 5 項）或含風險項目（例如牽涉共用元件、公開介面），先摘要說明重點與風險再詢問是否全部套用或挑選套用，不得未經摘要說明就直接大量修改。
4. 依重構涉及的程式碼類型指派角色執行修改（見〈Agent 指派〉）：一般程式碼 `sw-developer`，LLM/Agent 相關 `llm-developer`，雲端整合/外部服務 `cloud-developer`；同一次 `quick` 涉及多種類型時可分工執行，不必侷限單一角色。
5. 套用修改後，執行可用的驗證手段（相關測試、build、lint），確認行為未改變；無法執行時明確告知為驗證缺口。
6. 簡短總結修改了哪些檔案、各檔案修改摘要、驗證結果與殘留風險。
7. 依〈`quick` 輕量紀錄〉，將本次執行摘要追加寫入 `.runtime/refactor/quick-logs/log-<YYYYMMDD>.md`。此步驟為必要動作，不可因「只是小修改」而省略。

`quick` 模式的限制：

- 不建立 `.runtime/refactor/<TASK-NAME>/` 底下完整的計畫／報告檔案結構（`refactor-plan.md`、`step-*-output.md`、`refactor-report.md` 等一律不產生），只在對話中回報詳細結果，並於 `quick-logs/log-<YYYYMMDD>.md` 留一筆摘要紀錄。
- 不適合大範圍、跨模組或有相依風險的重構；執行中發現範圍或風險超出預期時，應停下並建議改用 `plan`。

### `quick` 輕量紀錄

`quick` 模式不建立完整的計畫／報告檔案，但每次執行完成後（無論是否套用修改，只要完成過步驟 1-6 的分析與回報）都必須在輕量 log 檔追加一行紀錄，作為「有做過什麼修改」的最低限度存證，方便日後查核。

- **檔案路徑**：`.runtime/refactor/quick-logs/log-<YYYYMMDD>.md`，`<YYYYMMDD>` 為執行當下的日期（依〈時間戳〉取得真實系統時間，不得自行推估）；同一天內多次 `quick` 執行共用同一份檔案。`quick-logs/` 目錄不存在時須先建立。
- **寫入方式**：只追加（append），不覆寫、不刪除既有內容。檔案不存在時，先建立並寫入標題列 `# refactor quick 輕量紀錄 <YYYY-MM-DD>`，再追加當次紀錄。每筆紀錄之間須以一個空行分隔，不得緊接著寫在前一筆紀錄的下一行，方便日後逐筆查閱。
- **每筆紀錄格式**：每筆紀錄為一個多行區塊，欄位固定為「時間、問題描述、執行範圍、修改檔案、驗證、摘要」：

  ```
  - 時間: HH:mm
    問題描述: <使用者下達的原始重構描述或問題陳述，未指定範圍時填「分析目前 git diff」，保留使用者原意，不過度改寫>
    執行範圍: <依步驟 1 分析後實際判斷需異動的檔案／模組>
    修改檔案: <file1, file2, ...；未實際套用修改時填「無」>
    驗證: <通過 / 驗證缺口：原因>
    摘要: <一句話說明改了什麼、為什麼>
  ```

- **範例**：

  ```
  - 時間: 14:32
    問題描述: appStore.ts 裡多處重複的 loading 狀態切換邏輯，想抽出共用函式
    執行範圍: apps/mars-agent/src/renderer/stores/appStore.ts
    修改檔案: appStore.ts
    驗證: 通過（npm run test -- appStore）
    摘要: 抽出重複的 loading 狀態切換邏輯為共用函式
  ```

- 這份紀錄只是最低限度的「時間＋問題描述＋執行範圍＋結果」存證，不是重構報告；若使用者需要更完整的問題盤點、風險評估或驗證報告，應改用 `plan`/`execute`，不要試圖把 `quick-logs/log-<YYYYMMDD>.md` 當成 `refactor-report.md` 的替代品。

## `plan`

盤點問題、評估風險，建立 `.runtime/refactor/<TASK-NAME>/refactor-plan.md`。

參數：`<目標描述>`（可包含要重構的範圍、動機、相關的 `code-reviewer` `report-*.md` 或 `dev-pilot` `PLAN-NAME` 等線索）

必要流程：

1. 蒐集現有依據：使用者提供的範圍與動機描述。若提及 `code-reviewer` 報告，讀取 `.runtime/code-reviewer/<PLAN-NAME>/report-*.md`，聚焦其中 simplification／efficiency／reuse 類 finding；若提及 `dev-pilot` `PLAN-NAME`，讀取 `.runtime/dev-pilot/<PLAN-NAME>/plan.md` 掌握原始實作脈絡。找不到對應檔案時明確告知使用者，不得臆測其內容。
2. 實際閱讀相關程式碼，盤點目前現況與具體問題（壞味道、重複、耦合、效能問題等），每項問題附上檔案與行號佐證。
3. 評估風險：受影響範圍（檔案數、呼叫方數量）、是否有測試覆蓋、是否為共用/核心模組、是否涉及對外介面（API、UI 行為）變更；風險偏高的部分要具體說明會如何降低風險（例如拆更小步驟、保留舊介面過渡期）。
4. 依風險與問題規劃重構步驟：拆成 2 到 8 個步驟，每步驟包含 `ID`、名稱、Agent、模式、依賴、狀態、Instructions、Output、驗證方式（欄位格式比照 `dev-pilot`/`debugger` 的步驟結構，額外要求每步驟必須寫明「如何驗證這步驟沒有改變行為」）。牽涉多個檔案或高風險修改時，應拆成更小的子步驟，降低中途中斷造成的損失範圍。
5. `TASK-NAME` 依〈共同規則〉決定。
6. 寫入 `refactor-plan.md` 後，向使用者展示重構目標、現況問題、風險評估與步驟清單，並等待確認；不得自動進入 `execute`。

`refactor-plan.md` 最低必要欄位：

- `Task Name`
- 重構目標與範圍
- 目前現況與問題（佐證：檔案＋行號）
- 風險評估（受影響範圍、測試覆蓋、是否涉及對外介面）
- 建立時間
- 最後更新
- 整體狀態
- 重構步驟清單，每步驟含 Instructions、Output 與驗證方式區塊

## `modify`

調整既有 `.runtime/refactor/<TASK-NAME>/refactor-plan.md`。

必要流程：

1. 讀取現有 `refactor-plan.md`，掌握已完成、進行中、待執行與失敗步驟。
2. 檢查是否有對應的 `verify` 報告：掃描 `.runtime/refactor/<TASK-NAME>/` 目錄下的 `verify-*.md`。
   - **若存在且結論非「通過」**：取檔名時間戳最新的一份，讀取其發現內容（行為不等價的具體差異），以此作為本次調整的主要依據，規劃對應的修正或補強步驟。使用者若同時提供修改描述，兩者一併納入，但 `verify` 報告內容優先於臆測；變更摘要中需註明依據哪一份 `verify` 報告。
   - **若不存在**：依使用者提供的修改描述調整計畫。
3. 產出「修改前 → 修改後」變更摘要。
4. 等待使用者確認後才寫回 `refactor-plan.md`。
5. 寫回時更新「最後更新」時間。

保護規則：

- `✅ done` 步驟不得直接修改；若使用者堅持，先說明風險並請求二次確認。
- `🔄 running` 步驟修改前必須提示可能造成狀態不一致。
- 移除或插入步驟時，必須同步檢查並修正依賴關係，不能留下不存在的依賴。

## `execute`

按 `refactor-plan.md` 執行未完成步驟，直接修改程式碼。

參數：

- `manual`：預設。每個步驟完成後暫停，詢問繼續、重試、略過或中止。
- `auto`：每個步驟完成後自動進入下一步；失敗時仍必須暫停。

必要流程：

1. 讀取 `refactor-plan.md`，列出待執行步驟、依賴與模式；依〈共同規則〉先做一致性自檢。若發現整體狀態或任一步驟狀態為 `🔄 running`，且無法確認是本次呼叫的延續，視為疑似中斷：檢查對應 `step-<NNN>-output.md` 是否存在且完整，缺失或不完整則將該步驟改為 `⏸ interrupted` 並註記證據，向使用者回報並提供選項（重跑／確認部分產出後接續／標記失敗跳過／改呼叫 `plan` 重新分析），未取得決策前不得自動繼續。
2. 每步驟開始前，將狀態更新為 `🔄 running` 並記錄開始時間；此寫入必須先落地，才能開始該步驟的實際重構工作。
3. 以該步驟指定的 Agent 角色視角執行 Instructions，實際修改原始程式碼檔案，**只做結構性調整、不改變外部行為**；步驟內部若含多個子任務，完成一個子任務即追加寫入 `step-<NNN>-output.md`，記錄修改了哪些檔案、修改內容摘要、對應到 `refactor-plan.md` 的哪一項問題，不等整個步驟結束才一次寫入。
4. 步驟完成後：
   - 依該步驟規劃的驗證方式，執行可用的驗證手段（相關測試、build、lint），確認行為未改變；無法執行時列為驗證缺口，不得假設已通過。
   - 更新 `refactor-plan.md` 的 Output、狀態與完成時間。
   - 若執行中發現原本規劃的做法會改變外部行為，須誠實記錄並暫停，不得為了完成步驟而擴大成需求變更或虛報成功。
5. 所有步驟完成後：
   - 執行整體驗證手段（完整相關測試、build 或 lint），確認整體行為與重構前等價；無法執行時列為驗證缺口。
   - 產出 `.runtime/refactor/<TASK-NAME>/refactor-report.md`。
   - 更新整體狀態。

`refactor-report.md` 至少包含：

- Task Name
- 重構目標摘要
- 修改內容（變更檔案清單＋各檔案修改摘要）
- 行為等價驗證結果（含使用的驗證方法；無法驗證的部分列為驗證缺口）
- 殘留風險／未盡事項
- 建議後續動作

執行約束：

- `sequential` 步驟必須等待所有依賴步驟 `✅ done`。
- `parallel` 且無未完成依賴的步驟，可以在同一輪一次性觸發。
- 任何步驟失敗都要記錄原因，狀態標為 `❌ failed`，並暫停等待使用者決策。
- `auto` 模式仍要在每步驟開始前簡短回報目前步驟，保持透明度。

## `verify`

對已完成 `execute` 的任務重新驗證，確認行為與重構前確實等價，不修改程式碼或 `refactor-plan.md`。

必要流程：

1. 讀取 `refactor-plan.md`、`refactor-report.md`，確認宣稱的修改內容與已使用的驗證方式。
2. 實際重跑：相關測試套件、build、lint，以及計畫中提到的手動比對方式（如有）。
3. 比對「宣稱行為等價」與「實際驗證結果」的落差；若發現行為確實改變（不只是程式碼結構不同，而是輸出或行為不同）或引入新副作用，具體列出（檔案路徑、行為、預期與實際差異）。
4. 寫入 `.runtime/refactor/<TASK-NAME>/verify-<YYYYMMDD-HHmm>.md`，不覆蓋舊記錄。

`verify-*.md` 至少包含：

- Task Name
- 驗證時間
- 驗證方法
- 結果（通過／未通過／部分通過）
- 發現的問題（如有，具體到檔案與行為，並註明是否為行為不等價或新引入的副作用）
- 建議後續（結論通過可視為結案；未通過或部分通過時建議呼叫 `modify` 調整計畫後再次 `execute`）

## `status`

顯示 `TASK-NAME` 目前狀態，不修改任何檔案。

輸出內容：

- 重構目標摘要、目前整體狀態
- 各重構步驟狀態
- 是否已有 `refactor-report.md`
- 歷來 `verify-*.md` 清單與最新一筆結論
- 最後更新時間

## Agent 指派

| 角色 | 用途 |
|------|------|
| `sw-developer` | 一般前後端、DB、共用元件程式碼的重構實作 |
| `llm-developer` | LLM provider、prompt、RAG/agent 相關程式碼的重構實作 |
| `cloud-developer` | OAuth、雲端 API、部署與外部服務整合相關程式碼的重構實作 |
| `code-reviewer` | 重構前的問題輸入來源（`report-*.md` 的 simplification/efficiency/reuse finding）；重構後可另外呼叫做獨立品質複查 |
| `qc-qa` | 驗證方法設計、行為等價的通過/不通過裁定，風險較高的重構建議納入 |
| `sw-expert` | 架構層級的重構決策（例如涉及模組邊界重新設計） |

指派依據：依重構涉及的程式碼類型決定，一個計畫的不同步驟可以指派給不同角色；不確定時預設 `sw-developer`。其餘角色需求可比照 `dev-pilot`〈Agent 指派〉表格援用。

## 與其他 SKILL 的銜接

- `code-reviewer` 的 `report-*.md` 若包含 simplification/efficiency/reuse 類 finding，可作為 `quick` 或 `plan` 的重構依據來源，在描述中指出報告檔名；`refactor` 不會自動讀取所有既有報告，需使用者明確指出。
- 若過程中發現的是行為缺陷（bug）而非結構問題，不得在 `refactor` 步驟中直接修，應記錄後交給 `/debugger find` 處理；`debugger` 除錯過程中若發現需要重構（而非單純修 bug），也應在 `debug-report.md` 中註記建議，由使用者另外呼叫 `/refactor`，兩者不會互相自動觸發。
- 若過程中發現的是新功能或需求變更，不得在 `refactor` 步驟中夾帶，應交由使用者另外呼叫 `/dev-pilot plan` 處理。
- `execute` 完成後，建議視需要另外呼叫 `/code-reviewer run <TASK-NAME>` 或 `/qc-qa` 對重構後的程式碼做獨立的品質／驗收複查；`refactor` 的 `verify` 只聚焦「行為是否仍與重構前等價」，不是全面 code review，兩者互補、非取代關係。

## 版本與備份機制

本 SKILL 的版本資訊固定記錄於 `SKILL.md` frontmatter 的 `version`（語意化版本 MAJOR.MINOR.PATCH）與 `updated`（`YYYY-MM-DD`）欄位，是版本的唯一事實來源。此機制適用於定義 SKILL 行為的 `SKILL.md`／`README.md`，不包含 `.runtime/refactor/` 等執行期資料。**任何修改 `SKILL.md` 或 `README.md` 內容之前**，必須依下列順序處理，不可只改內容而略過備份與版本更新：

1. 取得目前系統時間（PowerShell，見〈時間戳〉）。
2. 將修改前的完整 `SKILL.md`、`README.md`（僅備份實際有變動的檔案）複製到 `versions/` 子目錄，檔名格式：
   - `versions/SKILL-v<舊版本號>-<YYYYMMDD>.md`
   - `versions/README-v<舊版本號>-<YYYYMMDD>.md`
   - 已存在同名備份檔時，於檔名加上 `-<HHmm>` 區分，不得覆蓋既有備份。
3. 修改正式檔案內容。
4. 依變更幅度遞增版本號：
   - **PATCH**（如 `1.0.0` → `1.0.1`）：措辭修正、錯字、報告格式微調，不影響指令行為。
   - **MINOR**（如 `1.0.0` → `1.1.0`）：新增或調整流程步驟、新增指令參數、擴充判定基準，但既有指令介面與目錄結構相容。
   - **MAJOR**（如 `1.x.x` → `2.0.0`）：SKILL 名稱、指令介面或 `.runtime/refactor/<TASK-NAME>/` 目錄結構的重大變更，可能破壞既有使用方式。
5. 更新 `SKILL.md` frontmatter 的 `version` 與 `updated`。
6. 於 `CHANGELOG.md` 頂部新增一筆版本紀錄（格式見該檔案），既有歷史紀錄不得刪除或覆寫。
7. 依〈與其他 SKILL 目錄的同步〉，將更新後的 `SKILL.md`、`README.md`、`CHANGELOG.md`、`versions/` 同步複製到其餘四個 Agent 的 skills 目錄，保持五份內容完全一致。

## 與其他 SKILL 目錄的同步

新增或修改本 SKILL（包含本次建立）後，皆須將整個 `refactor/` 目錄（`SKILL.md`、`README.md`、`CHANGELOG.md`、`versions/`）同步複製到以下五個目錄，維持內容完全一致（依 `AGENTS.md`〈SKILL的更新〉規則，五個目錄皆須同步，不只使用者當次提及的目錄）：

```
.agent/skills/refactor/
.claude/skills/refactor/
.cline/skills/refactor/
.codex/skills/refactor/
.xyber/skills/refactor/
```

`.runtime/refactor/` 屬各次重構作業產出的執行期資料，不在同步範圍內。

## 溝通

- 回覆使用繁體中文。
- `quick` 套用修改前，若建議項目較多或含風險項目，先摘要重點與風險再詢問，不可未經說明就直接大量修改。
- `plan` 完成後先給重構目標、現況問題與風險評估，再列重構步驟，等待確認，不自動進入 `execute`。
- `execute` 執行中要明確說明目前步驟、狀態與下一步；發現規劃做法會改變外部行為時要誠實回報並暫停，不能為了完成步驟而虛報成功。
- 驗證缺口誠實揭露，不可宣稱「行為等價」但實際未驗證。
- 失敗或發現新問題（bug、需求變更）時不要靜默處理或夾帶修正；記錄原因、影響範圍，並依〈與其他 SKILL 的銜接〉導向正確的 SKILL 處理。
