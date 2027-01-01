# refactor：程式碼重構任務導航員

`refactor` 把「重構」明確定義為「只改變程式碼內部結構、可讀性、重複度或效能，不改變外部可觀察行為」的工作，提供兩種運作模式：`quick`（輕量單次執行）與 `plan`/`execute`/`verify`（完整生命週期，結構參考 `dev-pilot`/`debugger` 的 `plan`/`execute` 分離哲學）。

---

## 適用場景

- 想針對目前工作目錄的變更（`git diff`）或指定的檔案/函式，快速拿到重構建議並直接套用 → `quick`
- 重構範圍明確、風險低（重新命名、抽取函式、去重複、簡化條件判斷） → `quick`
- 重構跨多個檔案/模組、涉及介面或資料結構變更、需要分階段執行 → `plan` + `execute`
- 重構對象是核心邏輯或共用元件，想先看過計畫、風險評估，確認方向後再動手 → `plan` + `execute`
- 想要一份可查閱的重構紀錄與驗證報告，而不只是改完就結束 → `plan` + `execute`
- `code-reviewer` 報告裡有 simplification/efficiency/reuse 類 finding，想系統性處理 → `plan`（引用報告檔名）

---

## 快速開始

### 指令語法

```
/refactor help [quick|plan|modify|execute|verify|status]
/refactor quick [範圍或描述]
/refactor plan <目標描述>
/refactor modify <TASK-NAME> <修改描述>
/refactor execute <TASK-NAME> [auto|manual]
/refactor verify <TASK-NAME>
/refactor status <TASK-NAME>
```

### `help` 參數說明

| 用法 | 說明 |
|------|------|
| `/refactor help` | 列出所有子指令的語法摘要與典型工作流程 |
| `/refactor help quick` | 顯示 `quick` 的詳細參數說明與範例 |
| `/refactor help execute` | 顯示 `execute` 的詳細參數說明（含 auto/manual 差異） |
| `/refactor help verify` | 顯示 `verify` 的詳細參數說明 |

---

## 工作流程一：`quick`（輕量單次重構）

**適合**：範圍明確、低風險，或想針對目前 diff 快速處理。

```
/refactor quick
```
→ 沒帶範圍參數時，`refactor` 執行 `git diff` 取得目前異動的檔案清單，分析並列出重構建議。

```
/refactor quick apps/mars-agent/src/renderer/stores/appStore.ts
```
→ 針對指定檔案分析，列出建議（附檔案與行號依據），若建議較多或含風險項目會先摘要說明再詢問是否套用，接著依程式碼類型指派角色（`sw-developer`／`llm-developer`／`cloud-developer`）直接修改，套用後執行可用的測試/build/lint 驗證行為未變，最後簡短總結；不建立 `refactor-plan.md`、`step-*-output.md` 等完整計畫檔案，但會在 `.runtime/refactor/quick-logs/log-<YYYYMMDD>.md` 追加一筆多行摘要紀錄（時間、問題描述、執行範圍、修改檔案、驗證、摘要六個欄位，每筆紀錄之間空一行分隔），例如：

```
- 時間: 14:32
  問題描述: appStore.ts 裡多處重複的 loading 狀態切換邏輯，想抽出共用函式
  執行範圍: apps/mars-agent/src/renderer/stores/appStore.ts
  修改檔案: appStore.ts
  驗證: 通過（npm run test -- appStore）
  摘要: 抽出重複的 loading 狀態切換邏輯為共用函式
```

若分析後發現範圍或風險超出預期，`refactor` 會停下來建議改用 `plan`。

---

## 工作流程二：`plan` / `execute` / `verify`（完整生命週期）

**適合**：跨多檔案、有風險，或想留下重構紀錄。

**步驟一：盤點問題，建立重構計畫**
```
/refactor plan agent-harness 底下 skill 掃描與載入邏輯重複散落在三個檔案，想抽出共用模組；相關報告 report-20260812-1530
```
→ `refactor` 讀取問題描述中提到的 `code-reviewer` 報告（`.runtime/code-reviewer/<PLAN-NAME>/report-20260812-1530.md`）作為線索，實際閱讀相關程式碼、盤點現況問題與風險，建立 `refactor-plan.md`，展示重構目標、現況問題、風險評估與步驟後**等待確認**。

**步驟一-B（可選）：調整重構計畫**
```
/refactor modify skill-scan-refactor-20260814 步驟 2 風險偏高，先加一個步驟補寫回歸測試再動手抽共用模組
```
→ 展示「修改前 → 修改後」變更摘要，等待確認後才寫入 `refactor-plan.md`。

**步驟二：執行重構**
```
/refactor execute skill-scan-refactor-20260814 manual
```
→ 依 `refactor-plan.md` 逐步執行，每個步驟直接修改真實程式碼檔案（只做結構調整、不改變外部行為），完成後暫停詢問：**繼續 / 重試 / 略過 / 中止**。全部完成後產出 `refactor-report.md`。

**步驟三：驗證行為等價**
```
/refactor verify skill-scan-refactor-20260814
```
→ 重新執行相關測試、build、lint，確認行為與重構前確實等價；若發現行為不等價或新副作用，寫入 `verify-<timestamp>.md` 並建議回到 `modify` 調整。

**步驟四（視需要）：獨立品質複查**
```
/code-reviewer run skill-scan-refactor-20260814
```
→ `refactor` 的 `verify` 只確認「行為是否等價」，若還想確認重構後程式碼本身是否符合規範、有無新引入的問題，另外呼叫 `code-reviewer`。

**隨時查看進度**
```
/refactor status skill-scan-refactor-20260814
```
→ 顯示目前狀態、各步驟進度、是否已有重構報告、歷來驗證結論，不修改任何檔案。

---

## 參數說明

### `quick` 參數

| 參數 | 說明 |
|------|------|
| `[範圍或描述]` | 檔案路徑、函式/類別名稱、模組名稱，或重構目標描述；省略時預設分析目前 `git diff` 的異動範圍 |

### `plan` 參數

| 參數 | 說明 |
|------|------|
| `<目標描述>` | 重構範圍與動機；可額外提及相關的 `code-reviewer` `report-*.md` 或 `dev-pilot` `PLAN-NAME`，`plan` 會讀取這些既有產出作為依據 |

### `execute` 參數

| 參數 | 說明 |
|------|------|
| `TASK-NAME` | 重構任務名稱，對應 `.runtime/refactor/<TASK-NAME>/` 目錄 |
| `auto` | 自動模式：步驟完成後自動繼續，直到全部完成或遇到失敗 |
| `manual`（預設）| 手動模式：每步驟完成後等待使用者確認才繼續 |

### `modify` 可修改的內容

| 修改類型 | 範例描述 |
|---------|---------|
| 調整風險評估或步驟順序 | 「這個步驟風險較高，拆成兩個更小的子步驟」 |
| 新增/移除步驟 | 「加一個步驟補寫回歸測試再動手」 |
| 更換 Agent | 「這個步驟涉及 OAuth 流程，改由 cloud-developer 執行」 |
| 調整依賴或執行模式 | 「步驟 2 和 3 改為 parallel 並行執行」 |

### `modify` 的依據來源優先序

`modify` 執行時會先掃描 `.runtime/refactor/<TASK-NAME>/` 目錄下的 `verify-*.md`：

| 情況 | 行為 |
|------|------|
| 存在且結論非「通過」 | 取檔名時間戳最新的一份，以其發現的行為不等價差異作為調整依據 |
| 不存在，或最新一份結論為「通過」 | 依使用者提供的修改描述調整計畫 |

---

## 輸出文件結構

`quick` 模式不建立 `<TASK-NAME>/` 計畫目錄，但每次執行完成後會在 `.runtime/refactor/quick-logs/log-<YYYYMMDD>.md` 追加一筆摘要紀錄（只追加、不覆寫，同一天共用同一份檔案，每筆紀錄之間空一行分隔）；對話中仍會回報完整結果。

`plan`/`execute` 模式：

```
.runtime/refactor/
  ├── quick-logs/
  │   └── log-<YYYYMMDD>.md      # quick 模式每次執行後追加的一筆摘要紀錄
  └── <TASK-NAME>/
      ├── refactor-plan.md         # 主重構計畫（目標 + 現況問題 + 風險評估 + 步驟清單 + 即時狀態）
      ├── step-001-output.md       # 各步驟詳細產出（修改了哪些檔案、修改摘要）
      ├── step-002-output.md
      ├── refactor-report.md       # execute 全部完成後的重構報告
      └── verify-<timestamp>.md    # 驗證報告（每次 verify 產生一份，不覆蓋）
```

**重要**：重構後的程式碼一律直接修改在原始檔案位置（例如 `apps/` 底下的真實程式碼），`.runtime/refactor/` 底下只保存過程紀錄與報告，不是程式碼本體的存放位置。

---

## 與 dev-pilot / debugger / code-reviewer 的分工

| 面向 | dev-pilot | debugger | refactor | code-reviewer |
|------|-----------|----------|----------|---------------|
| 目的 | 規劃並執行新功能開發 | 定位並修復既有 bug | 改善既有程式碼結構，行為不變 | 審查已產出程式碼的品質 |
| 觸發時機 | 開發任務一開始 | 發現 bug 之後，隨時可呼叫 | 想改善程式碼結構時，隨時可呼叫 | 計畫執行完成後（或任一時間點）主動呼叫 |
| 核心文件 | `plan.md` | `debug-plan.md` / `debug-report.md` | `refactor-plan.md` / `refactor-report.md`（`quick` 模式僅在 `quick-logs/log-<YYYYMMDD>.md` 追加一筆摘要） | `report-<timestamp>.md` |
| 工作目錄 | `.runtime/dev-pilot/<PLAN-NAME>/` | `.runtime/debugger/<CASE-NAME>/` | `.runtime/refactor/<TASK-NAME>/`（`quick` 僅寫 `.runtime/refactor/quick-logs/log-<YYYYMMDD>.md`） | `.runtime/code-reviewer/<PLAN-NAME>/` |
| 是否改程式碼 | 是 | 是 | 是（外部行為不變） | 否（只回報 findings） |

四者互相獨立、互不自動觸發，但可以銜接使用：`code-reviewer run` 的 simplification/efficiency finding 可交給 `refactor plan` 系統性處理；`refactor` 過程中若發現的是 bug，交給 `debugger find`，若是新功能/需求變更，交給 `dev-pilot plan`；`refactor execute` 完成後，也可另外呼叫 `code-reviewer run` 做重構後程式碼的品質複查。

---

## 注意事項

- `plan` 完成後**必須等待使用者確認**，不會自動進入 `execute` 直接改程式碼。
- `quick` 若建議項目較多或含風險項目，**必須先摘要說明**再詢問是否套用，不會未經說明就直接大量修改。
- `quick` 執行完成後一定會在 `.runtime/refactor/quick-logs/log-<YYYYMMDD>.md` 追加一筆摘要紀錄（時間、問題描述、執行範圍、修改檔案、驗證、摘要，每筆之間空一行分隔），作為最低限度的存證；這不是完整重構報告，若需要問題盤點、風險評估或驗證報告，請改用 `plan`/`execute`。
- `modify` 會展示變更摘要後**等待確認**，不會直接修改 `refactor-plan.md`；已完成步驟（`✅ done`）受保護，修改需二次確認。
- 步驟失敗時，**無論 `auto` 或 `manual` 模式均強制暫停**，等待使用者決策後才繼續。
- 重構步驟中發現 bug 或需求變更時，**不會夾帶修正**，只會記錄並提醒改呼叫 `debugger` 或 `dev-pilot`。
- `verify` 只確認「行為是否與重構前等價」，不是全面 code review；重構後程式碼本身的規範一致性，另外呼叫 `code-reviewer`。
- 同一個 `TASK-NAME` 的重構任務可以多次執行 `execute`，每次會接續目前狀態繼續未完成的步驟。

---

## 延伸建議（未來可考慮擴充，目前尚未實作）

以下是可以進一步完善重構流程的方向，供未來評估是否納入，目前版本（v1.1.0）**尚未實作**：

- **重構模式庫**：長期累積常見重構手法（Extract Method、Replace Conditional with Polymorphism 等）與適用場景，加速未來 `plan`/`quick` 的建議產出。
- **自動化行為快照比對**：重構前後自動擷取關鍵輸出（API 回應、UI 快照）做差異比對，補強測試覆蓋不足時的驗證手段。
- **與 code-reviewer 自動串接**：`code-reviewer run` 完成後，若 finding 集中在 simplification/efficiency 類別，主動提示是否要建立對應的 `refactor plan`（目前僅能由使用者手動引用報告檔名）。

如果之後要實作以上任一項，記得依〈版本與備份機制〉走完整的版本遞增與同步流程，不要略過。
