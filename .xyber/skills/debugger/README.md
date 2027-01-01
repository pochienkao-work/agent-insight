# debugger：除錯任務導航員

`debugger` 承接 `dev-pilot` 實作完成後（或任何其他來源）發現的 bug，把「找根因 → 除錯計畫 → 修復 → 驗證」拆成可逐步確認的流程，結構與運作方式參考 `dev-pilot` 的 `plan`/`execute` 分離哲學。

---

## 適用場景

- `dev-pilot` 計畫執行完成後，測試失敗、功能行為與預期不符
- 使用者回報線上或既有功能出現 bug，需要系統性定位根因並修復
- 想先看根因分析與除錯計畫、確認方向後，再實際動手改程式碼
- 修復後想要一份可查閱的除錯紀錄（`debug-plan.md` + `debug-report.md`），而不只是口頭改完就結束
- 需要獨立驗證「修復是否真的解決問題」，而不是修完就假設沒事

---

## 快速開始

### 指令語法

```
/debugger help [find|modify|fix|verify|status]
/debugger find <問題描述>
/debugger modify <CASE-NAME> <修改描述>
/debugger fix <CASE-NAME> [auto|manual]
/debugger verify <CASE-NAME>
/debugger status <CASE-NAME>
```

### `help` 參數說明

| 用法 | 說明 |
|------|------|
| `/debugger help` | 列出所有子指令的語法摘要與典型工作流程 |
| `/debugger help find` | 顯示 `find` 的詳細參數說明與範例 |
| `/debugger help fix` | 顯示 `fix` 的詳細參數說明（含 auto/manual 差異） |
| `/debugger help verify` | 顯示 `verify` 的詳細參數說明 |

### 工作流程

**步驟一：找錯誤，建立除錯計畫**
```
/debugger find 登入頁面在輸入錯誤密碼 3 次後，帳號鎖定邏輯沒有生效，錯誤訊息也沒有顯示；相關計畫 auth-lockout-20260810
```
→ `debugger` 讀取問題描述中提到的 `dev-pilot` 計畫（`.runtime/dev-pilot/auth-lockout-20260810/`）作為線索，實際重現或分析問題、找出根因假設，建立 `debug-plan.md`，展示問題摘要與除錯步驟後**等待確認**。

**步驟一-B（可選）：調整除錯計畫**
```
/debugger modify auth-lockout-20260810-debug 根因判斷有誤，鎖定邏輯本身沒問題，是前端沒有正確顯示後端回傳的錯誤代碼，請調整步驟聚焦前端
```
→ 展示「修改前 → 修改後」變更摘要，等待確認後才寫入 `debug-plan.md`。

**步驟二：除錯，修復程式碼**
```
/debugger fix auth-lockout-20260810-debug manual
```
→ 依 `debug-plan.md` 逐步執行，每個步驟直接修改真實程式碼檔案，完成後暫停詢問：**繼續 / 重試 / 略過 / 中止**。全部完成後產出 `debug-report.md`。

**步驟三：驗證修復結果**
```
/debugger verify auth-lockout-20260810-debug
```
→ 重新執行原始重現步驟與相關測試，確認問題確實解決；若仍有殘留問題，寫入 `verify-<timestamp>.md` 並建議回到 `modify` 調整。

**步驟四（視需要）：獨立品質複查**
```
/code-reviewer run auth-lockout-20260810-debug
```
→ `debugger` 的 `verify` 只確認「原問題是否解決」，若還想確認修復程式碼本身是否符合規範、有無新引入的問題，另外呼叫 `code-reviewer`。

**隨時查看進度**
```
/debugger status auth-lockout-20260810-debug
```
→ 顯示目前狀態、各步驟進度、是否已有除錯報告、歷來驗證結論，不修改任何檔案。

---

## 參數說明

### `find` 參數

| 參數 | 說明 |
|------|------|
| `<問題描述>` | 錯誤訊息、log、重現步驟、影響範圍；可額外提及相關的 `dev-pilot` `PLAN-NAME`、`diagnose-*.md` 或 `code-reviewer` `report-*.md` 檔名，`find` 會讀取這些既有產出作為根因分析線索 |

### `fix` 參數

| 參數 | 說明 |
|------|------|
| `CASE-NAME` | 除錯案例名稱，對應 `.runtime/debugger/<CASE-NAME>/` 目錄 |
| `auto` | 自動模式：步驟完成後自動繼續，直到全部完成或遇到失敗 |
| `manual`（預設）| 手動模式：每步驟完成後等待使用者確認才繼續 |

### `modify` 可修改的內容

| 修改類型 | 範例描述 |
|---------|---------|
| 修正根因判斷 | 「根因判斷有誤，問題其實在前端顯示邏輯」 |
| 新增/移除步驟 | 「加入一個步驟補寫回歸測試」 |
| 更換 Agent | 「這個步驟改由 sw-expert 分析架構層級的原因」 |
| 調整依賴或執行模式 | 「步驟 2 和 3 改為 parallel 並行執行」 |

### `modify` 的依據來源優先序

`modify` 執行時會先掃描 `.runtime/debugger/<CASE-NAME>/` 目錄下的 `verify-*.md`：

| 情況 | 行為 |
|------|------|
| 存在且結論非「通過」 | 取檔名時間戳最新的一份，以其發現的殘留問題作為調整依據 |
| 不存在，或最新一份結論為「通過」 | 依使用者提供的修改描述調整計畫 |

---

## 輸出文件結構

```
.runtime/debugger/<CASE-NAME>/
  ├── debug-plan.md                # 主除錯計畫（問題描述 + 根因分析 + 步驟清單 + 即時狀態）
  ├── step-001-output.md           # 各步驟詳細產出（修改了哪些檔案、修改摘要）
  ├── step-002-output.md
  ├── debug-report.md              # fix 全部完成後的除錯報告
  └── verify-<timestamp>.md        # 驗證報告（每次 verify 產生一份，不覆蓋）
```

**重要**：修復後的程式碼直接修改在原始檔案位置（例如 `apps/` 底下的真實程式碼），`.runtime/debugger/` 底下只保存過程紀錄與報告，不是程式碼本體的存放位置。

---

## 與 dev-pilot / code-reviewer 的分工

| 面向 | dev-pilot | debugger | code-reviewer |
|------|-----------|----------|---------------|
| 目的 | 規劃並執行新功能開發 | 定位並修復既有 bug | 審查已產出程式碼的品質 |
| 觸發時機 | 開發任務一開始 | 發現 bug 之後，隨時可呼叫 | 計畫執行完成後（或任一時間點）主動呼叫 |
| 核心文件 | `plan.md` | `debug-plan.md` / `debug-report.md` | `report-<timestamp>.md` |
| 工作目錄 | `.runtime/dev-pilot/<PLAN-NAME>/` | `.runtime/debugger/<CASE-NAME>/` | `.runtime/code-reviewer/<PLAN-NAME>/` |
| 是否改程式碼 | 是 | 是 | 否（只回報 findings） |

三者互相獨立、互不自動觸發，但可以銜接使用：`dev-pilot execute` 或 `code-reviewer run` 發現的問題可交給 `debugger find` 定位根因與修復；`debugger` 除錯過程中若發現原計畫本身需要調整，交回 `dev-pilot modify` 處理；`debugger fix` 完成後，也可另外呼叫 `code-reviewer run` 做修復程式碼本身的品質複查。

---

## 注意事項

- `find` 完成後**必須等待使用者確認**，不會自動進入 `fix` 直接改程式碼。
- `modify` 會展示變更摘要後**等待確認**，不會直接修改 `debug-plan.md`；已完成步驟（`✅ done`）受保護，修改需二次確認。
- 步驟失敗時，**無論 `auto` 或 `manual` 模式均強制暫停**，等待使用者決策後才繼續。
- 找不到明確重現方式時，`find` 會在 `debug-plan.md` 中標示「重現步驟待確認」，不會用臆測的根因直接規劃修復步驟。
- `verify` 只確認「原問題是否解決」，不是全面 code review；修復程式碼本身的規範一致性、簡化空間，另外呼叫 `code-reviewer`。
- 同一個 `CASE-NAME` 的除錯案例可以多次執行，每次 `fix` 會接續目前狀態繼續未完成的步驟。

---

## 延伸建議（未來可考慮擴充，目前尚未實作）

以下是可以進一步完善除錯流程的方向，供未來評估是否納入，目前版本（v1.0.0）**尚未實作**：

- **`bisect`**：對有明確「以前是好的、現在壞了」情境，比照 `git bisect` 精神，輔助定位是哪一次變更引入問題。
- **根因模式庫**：長期累積常見根因類型與對應排查手法（例如時區、併發競態、快取失效），加速未來 `find` 的分析效率。
- **與背景任務排程整合**：讓 CI 測試失敗時可自動建立 `debugger` 案例雛形（目前僅能由使用者手動呼叫 `find`）。

如果之後要實作以上任一項，記得依〈版本與備份機制〉走完整的版本遞增與同步流程，不要略過。
