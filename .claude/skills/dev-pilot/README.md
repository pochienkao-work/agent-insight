# dev-pilot：開發任務導航員

`dev-pilot` 提供兩種運作模式：`quick`（輕量單次執行，適合範圍明確、影響有限的小型開發任務）與 `plan`/`modify`/`execute`/`diagnose`（完整生命週期，將複雜的開發任務分解為可逐步確認的實作計畫，並支援自動或手動模式執行，讓使用者完整掌控每個步驟的進度與結果）。

---

## 適用場景

- 小型、範圍明確、影響有限的開發任務，想直接做完並留一筆紀錄，不想背整套計畫檔案的開銷 → `quick`
- 任務跨越多個開發領域，需要分階段實作（例：需求分析 → DB 設計 → 後端 → 前端 → 測試） → `plan` + `execute`
- 希望先看計畫、確認方向，再逐步執行 → `plan` + `execute`
- 需要可查閱的執行紀錄（`plan.md` 保存完整狀態與產出） → `plan` + `execute`
- 大型功能開發，想要自動連續執行但保留失敗時的人工介入能力 → `plan` + `execute`

`quick` 執行中若發現範圍或風險超出預期、需要拆成多步驟，會停下並建議改用 `plan`；不應該勉強用 `quick` 硬做完大型任務。

---

## 快速開始

### 指令語法

```
/dev-pilot help [quick|plan|modify|execute|diagnose]
/dev-pilot quick <任務描述>
/dev-pilot plan <任務描述>
/dev-pilot modify <PLAN-NAME> <修改描述>
/dev-pilot execute <PLAN-NAME> [auto|manual]
/dev-pilot diagnose <PLAN-NAME> [step-NNN]
```

程式碼審查（code review）已抽離為獨立的 `code-reviewer` SKILL，語法為 `/code-reviewer run <PLAN-NAME> [all|changes|plan]`，詳見該 SKILL 說明。

### `help` 參數說明

| 用法 | 說明 |
|------|------|
| `/dev-pilot help` | 列出所有子指令的語法摘要與典型工作流程 |
| `/dev-pilot help quick` | 顯示 `quick` 的詳細參數說明與範例 |
| `/dev-pilot help plan` | 顯示 `plan` 的詳細參數說明與範例 |
| `/dev-pilot help modify` | 顯示 `modify` 的詳細參數說明與可修改類型 |
| `/dev-pilot help execute` | 顯示 `execute` 的詳細參數說明（含 auto/manual 差異） |
| `/dev-pilot help diagnose` | 顯示 `diagnose` 的詳細參數說明與問題類型清單 |

### 工作流程零：`quick`（輕量單次開發）

**適合**：範圍明確、影響有限，可以一次做完的小型開發任務。

```
/dev-pilot quick 為 apps/agent-platform/api/routers/health.py 的 /healthz 回應加入 version 欄位
```
→ `dev-pilot` 讀取相關程式碼、列出實作方式，若改動範圍較大或含風險項目會先摘要說明再詢問是否套用，接著依程式碼類型指派角色（`sw-developer`／`llm-developer`／`cloud-developer`）直接修改，套用後執行可用的測試/build/lint 驗證，最後簡短總結；不建立 `plan.md`、`step-*-output.md` 等完整計畫檔案，但會在 `.runtime/dev-pilot/quick-logs/log-<YYYYMMDD>.md` 追加一筆多行摘要紀錄（時間、問題描述、執行範圍、修改檔案、驗證、摘要六個欄位，每筆紀錄之間空一行分隔），例如：

```
- 時間: 15:10
  問題描述: /healthz 回應需要加入 version 欄位，方便前端判斷目前部署版本
  執行範圍: apps/agent-platform/api/routers/health.py
  修改檔案: health.py
  驗證: 通過（pytest tests/test_health.py）
  摘要: /healthz 回應加入 version 欄位
```

若分析後發現範圍或風險超出預期，`dev-pilot` 會停下來建議改用 `plan`。

### 工作流程一：`plan` / `modify` / `execute` / `diagnose`（完整生命週期）

**適合**：跨多個開發領域、有風險，或想留下完整計畫與執行紀錄。

**步驟零（可選）：查看指令說明**
```
/dev-pilot help
/dev-pilot help execute
```
→ 不帶參數顯示整體語法摘要；加上子指令名稱顯示該子指令的詳細說明。

**步驟一：建立計畫**
```
/dev-pilot plan 為 ai-portal 加入使用者角色權限管理（RBAC）
```
→ dev-pilot 分析任務、拆解步驟、建立 `plan.md`，展示計畫後**等待確認**。

**步驟一-B（可選）：修改計畫**
```
/dev-pilot modify rbac-20260508 在步驟 2 和步驟 3 之間加入安全審查步驟
```
→ 展示「修改前 → 修改後」變更摘要，等待確認後才寫入 `plan.md`。

**步驟二：執行計畫（手動模式）**
```
/dev-pilot execute rbac-20260508 manual
```
→ 每個步驟完成後暫停，詢問：**繼續 / 重試 / 略過 / 中止**。

**步驟二：執行計畫（自動模式）**
```
/dev-pilot execute rbac-20260508 auto
```
→ 步驟完成後自動進入下一步，失敗時才暫停等待指示。

**步驟三（視需要）：診斷執行問題**
```
/dev-pilot diagnose rbac-20260508          # 診斷所有異常步驟
/dev-pilot diagnose rbac-20260508 step-003 # 診斷特定步驟
```
→ 結果不如預期時，分析預期與實際落差，找出根因並給出具體改善建議。

**步驟四（視需要）：審查執行成果**

審查已改由獨立的 `code-reviewer` SKILL 提供，`dev-pilot` 本身不再有 `review` 子指令：

```
/code-reviewer run rbac-20260508         # 審查計畫、產出與程式變更
/code-reviewer run rbac-20260508 changes # 聚焦審查程式碼與文件變更
/code-reviewer run rbac-20260508 plan    # 聚焦審查計畫品質與交付完整性
```
→ 採用 code review 立場列出 findings、驗證結果、測試缺口與殘餘風險，並產出 `.runtime/code-reviewer/<PLAN-NAME>/report-<YYYYMMDD-HHmm>.md`。
例如 `/code-reviewer run email-agent-codex-20260520` 會產生 `.runtime/code-reviewer/email-agent-codex-20260520/report-<YYYYMMDD-HHmm>.md`。

**步驟五（視需要）：依審查報告調整計畫**
```
/dev-pilot modify email-agent-codex-20260520 依審查報告修正
```
→ `modify` 會先掃描 `.runtime/code-reviewer/email-agent-codex-20260520/`，若找到 report（有多份時取時間戳最新的一份），直接以其 Findings 作為調整依據規劃修正步驟，不需要使用者自己把 finding 內容複製貼上；若該目錄底下沒有任何 report，才退回依使用者這句修改描述本身調整計畫。

---

## 參數說明

### `quick` 參數

| 參數 | 說明 |
|------|------|
| `<任務描述>` | 要新增或調整的功能、設定或程式碼範圍描述；範圍不明確時 `dev-pilot` 會詢問要異動哪些檔案，不會臆測 |

### `execute` 參數

| 參數 | 說明 |
|------|------|
| `PLAN-NAME` | 計畫名稱，對應 `.runtime/dev-pilot/<PLAN-NAME>/` 目錄 |
| `auto` | 自動模式：步驟完成後自動繼續，直到全部完成或遇到失敗 |
| `manual`（預設）| 手動模式：每步驟完成後等待使用者確認才繼續 |

### `diagnose` 參數

| 參數 | 說明 |
|------|------|
| `PLAN-NAME` | 計畫名稱，對應 `.runtime/dev-pilot/<PLAN-NAME>/` 目錄 |
| `step-NNN`（可選）| 指定診斷單一步驟（如 `step-002`）；省略則診斷所有狀態異常的步驟 |

`code-reviewer` 的 `run` 參數說明請見該 SKILL 自身的說明文件，此處不重複列出。

診斷會識別以下問題類型：

| 問題類型 | 判斷依據 |
|---------|---------|
| 執行失敗 | 步驟狀態 `❌ failed` |
| 產出不完整 | Output 缺少 Instructions 要求的交付物 |
| 邏輯/品質問題 | 產出內容與目標不符、有明顯錯誤或遺漏 |
| 依賴問題 | 前置步驟產出不足導致當前步驟執行偏差 |
| 指令不明確 | Instructions 描述過於模糊導致產出偏差 |

### `modify` 可修改的內容

| 修改類型 | 範例描述 |
|---------|---------|
| 新增步驟 | 「在步驟 2 後新增安全審查步驟，指派 sw-expert」 |
| 移除步驟 | 「移除步驟 4，改由步驟 3 直接輸出」 |
| 修改指令 | 「步驟 3 的指令改為產出 OpenAPI 3.0 格式」 |
| 更換 Agent | 「步驟 2 改由 cloud-expert 負責」 |
| 調整依賴 | 「步驟 4 改為依賴步驟 2 而非步驟 3」 |
| 修改執行模式 | 「步驟 3 和 4 改為 parallel 並行執行」 |

### `modify` 的依據來源優先序

`modify` 執行時會先掃描 `.runtime/code-reviewer/<PLAN-NAME>/` 目錄：

| 情況 | 行為 |
|------|------|
| 目錄下存在 `report-*.md` | 取檔名時間戳最新的一份，讀取其 Findings／Coverage And Risks，以此規劃對應的修正步驟並指派 `sw-developer` 執行；使用者另外提供的修改描述會一併納入，但不得取代或略過 report 內列為 CONFIRMED／高嚴重度的 finding |
| 目錄下沒有任何 report | 退回依使用者提供的修改描述調整計畫（既有行為） |

這讓「`/code-reviewer run` → `/dev-pilot modify`」可以直接銜接，不需要使用者手動把審查發現的問題複製貼上到修改描述裡。

---

## 輸出文件結構

`quick` 模式不建立 `<PLAN-NAME>/` 計畫目錄，但每次執行完成後會在 `.runtime/dev-pilot/quick-logs/log-<YYYYMMDD>.md` 追加一筆摘要紀錄（只追加、不覆寫，同一天共用同一份檔案，每筆紀錄之間空一行分隔）；對話中仍會回報完整結果。

```
.runtime/dev-pilot/
  ├── quick-logs/
  │   └── log-<YYYYMMDD>.md              # quick 模式每次執行後追加的一筆摘要紀錄
  └── <PLAN-NAME>/
      ├── plan.md                            # 主計畫文件（步驟清單 + 即時狀態）
      ├── step-001-output.md                 # 各步驟詳細產出
      ├── step-002-output.md
      ├── summary.md                         # 全部完成後的執行摘要
      └── diagnose-<step|all>-<timestamp>.md # 診斷報告（每次 diagnose 產生一份）
```

`.runtime/code-reviewer/<PLAN-NAME>/report-<timestamp>.md` 為 `code-reviewer` 的產出，不再由 `dev-pilot` 自身寫入，詳見該 SKILL 說明。

最終規格或輸出文件放至 `.project/output/`。

---

## 與 ag-conductor 的差異

| 面向 | ag-conductor | dev-pilot |
|------|-------------|-----------|
| 操作模式 | 單一指令，規劃後詢問確認再執行 | 明確分為 `plan` 和 `execute` 兩個子指令 |
| 執行控制 | 每步驟後詢問確認 | 支援 `auto`（自動連續）或 `manual`（逐步確認）|
| 計畫重用 | 不易單獨重新執行已有計畫 | 可隨時用 `execute <PLAN-NAME>` 執行已有計畫 |
| 目錄位置 | `.runtime/ag-conductor/<task-id>/` | `.runtime/dev-pilot/<PLAN-NAME>/` |

---

## 注意事項

- `quick` 若改動範圍較大或含風險項目，**必須先摘要說明**再詢問是否套用，不會未經說明就直接大量修改。
- `quick` 執行完成後一定會在 `.runtime/dev-pilot/quick-logs/log-<YYYYMMDD>.md` 追加一筆摘要紀錄（時間、問題描述、執行範圍、修改檔案、驗證、摘要，每筆之間空一行分隔），作為最低限度的存證；這不是完整實作計畫，若需要步驟拆解、進度追蹤或執行報告，請改用 `plan`/`execute`。
- 任務本質是修復既有 bug，改用 `/debugger`；本質是不改變外部行為的結構調整，改用 `/refactor quick`；`quick` 只處理小型「新增／調整功能」類開發任務。
- `plan` 完成後**必須等待使用者確認**，不會自動進入執行。
- `modify` 會展示變更摘要後**等待確認**，不會直接修改 `plan.md`；已完成步驟（`✅ done`）受保護，修改需二次確認。
- 步驟失敗時，**無論 `auto` 或 `manual` 模式均強制暫停**，等待使用者決策後才繼續。
- `auto` 模式下，每個步驟開始前仍會說明「正在執行步驟 N」，保持執行透明度。
- 同一個 `PLAN-NAME` 的計畫可以多次執行，每次 `execute` 會接續目前狀態繼續未完成的步驟。
- `diagnose` 基於實際讀取的 `plan.md` 與 `step-NNN-output.md` 進行分析，每次執行產生獨立的時間戳記報告，不覆蓋歷史紀錄；診斷後通常接 `modify` 修正計畫，再重新 `execute`。
- 程式碼審查已抽離為獨立的 `code-reviewer` SKILL，`dev-pilot` 完成計畫後不會自動觸發審查，需另外呼叫 `/code-reviewer run <PLAN-NAME>`。
- `modify` 執行時會先檢查 `.runtime/code-reviewer/<PLAN-NAME>/` 是否有審查報告，若有則以最新一份報告的內容作為調整依據，若無才依使用者提供的修改描述調整，詳見〈`modify` 的依據來源優先序〉。
