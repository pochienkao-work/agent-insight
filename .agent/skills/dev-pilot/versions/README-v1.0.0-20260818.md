# dev-pilot：開發任務導航員

`dev-pilot` 將複雜的開發任務分解為可逐步確認的實作計畫，並支援自動或手動模式執行，讓使用者完整掌控每個步驟的進度與結果。

---

## 適用場景

- 任務跨越多個開發領域，需要分階段實作（例：需求分析 → DB 設計 → 後端 → 前端 → 測試）
- 希望先看計畫、確認方向，再逐步執行
- 需要可查閱的執行紀錄（`plan.md` 保存完整狀態與產出）
- 大型功能開發，想要自動連續執行但保留失敗時的人工介入能力

---

## 快速開始

### 指令語法

```
/dev-pilot help [plan|modify|execute|diagnose]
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
| `/dev-pilot help plan` | 顯示 `plan` 的詳細參數說明與範例 |
| `/dev-pilot help modify` | 顯示 `modify` 的詳細參數說明與可修改類型 |
| `/dev-pilot help execute` | 顯示 `execute` 的詳細參數說明（含 auto/manual 差異） |
| `/dev-pilot help diagnose` | 顯示 `diagnose` 的詳細參數說明與問題類型清單 |

### 工作流程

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

```
.runtime/dev-pilot/<PLAN-NAME>/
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

- `plan` 完成後**必須等待使用者確認**，不會自動進入執行。
- `modify` 會展示變更摘要後**等待確認**，不會直接修改 `plan.md`；已完成步驟（`✅ done`）受保護，修改需二次確認。
- 步驟失敗時，**無論 `auto` 或 `manual` 模式均強制暫停**，等待使用者決策後才繼續。
- `auto` 模式下，每個步驟開始前仍會說明「正在執行步驟 N」，保持執行透明度。
- 同一個 `PLAN-NAME` 的計畫可以多次執行，每次 `execute` 會接續目前狀態繼續未完成的步驟。
- `diagnose` 基於實際讀取的 `plan.md` 與 `step-NNN-output.md` 進行分析，每次執行產生獨立的時間戳記報告，不覆蓋歷史紀錄；診斷後通常接 `modify` 修正計畫，再重新 `execute`。
- 程式碼審查已抽離為獨立的 `code-reviewer` SKILL，`dev-pilot` 完成計畫後不會自動觸發審查，需另外呼叫 `/code-reviewer run <PLAN-NAME>`。
- `modify` 執行時會先檢查 `.runtime/code-reviewer/<PLAN-NAME>/` 是否有審查報告，若有則以最新一份報告的內容作為調整依據，若無才依使用者提供的修改描述調整，詳見〈`modify` 的依據來源優先序〉。
