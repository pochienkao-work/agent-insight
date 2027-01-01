---
name: debugger
description: 除錯任務導航員，銜接 dev-pilot 實作後（或任何情境）發現的 bug 除錯：找出問題根因並建立除錯計畫（debug-plan.md），再依計畫執行除錯與修復、直接修改程式碼，完成後產出除錯報告（debug-report.md）；支援 modify 調整計畫、verify 驗證修復是否確實解決問題。適用於以 .runtime/debugger/<CASE-NAME>/ 管理單一除錯案例的完整生命週期。
version: 1.0.0
updated: 2026-08-13
triggers:
  - "debugger"
  - "/debugger"
  - "除錯"
  - "抓蟲"
  - "找bug"
  - "debug"
---

# debugger：除錯任務導航員

`debugger` 將「發現 bug → 找根因 → 除錯計畫 → 修復程式碼 → 驗證結果」拆成可確認、可執行、可追蹤的流程，結構與運作方式參考 `dev-pilot`（`plan`/`modify`/`execute` 的分離哲學），專門承接 `dev-pilot` 實作完成後（或任何其他來源，例如使用者回報、測試失敗、上線後問題）發現的 bug 除錯。核心工作目錄是 `.runtime/debugger/<CASE-NAME>/`，核心文件是 `debug-plan.md`。

**SKILL 版本**：`v1.0.0`（更新日期：2026-08-13）。版本號與更新日期為本檔案 frontmatter 的 `version` / `updated` 欄位，任何修改都必須依〈版本與備份機制〉更新，不得只改內容不改版本。

若需要完整範例、互動示範或詳細格式，讀取同目錄的 `README.md`；`SKILL.md` 只定義執行時必須遵守的規則。

## 指令

```
/debugger help [find|modify|fix|verify|status]
/debugger find <問題描述>
/debugger modify <CASE-NAME> <修改描述>
/debugger fix <CASE-NAME> [auto|manual]
/debugger verify <CASE-NAME>
/debugger status <CASE-NAME>
```

| 子指令 | 目的 |
|--------|------|
| `help` | 顯示語法、參數與典型流程摘要 |
| `find` | 找錯誤：分析問題、定位根因，建立除錯計畫 `debug-plan.md` |
| `modify` | 依使用者描述或 `verify` 結果調整既有除錯計畫 |
| `fix` | 除錯：依 `debug-plan.md` 逐步執行除錯，直接修改程式碼，完成後產出 `debug-report.md` |
| `verify` | 對已完成 `fix` 的案例重新驗證，確認問題確實解決，不修改程式碼或計畫 |
| `status` | 顯示案例目前進度與狀態，不修改任何檔案 |

`find` 對應使用者說的「找錯誤指令」（找到問題、建立除錯計畫），`fix` 對應「除錯指令」（依計畫實際除錯、修復程式碼並產出報告）；兩者刻意分離，比照 `dev-pilot` 的 `plan`/`execute`：`find` 完成後停下來等待確認，避免在還沒確認根因與修復方向前就直接改動程式碼。

## 共同規則

- 所有除錯過程文件（`debug-plan.md`、`step-*-output.md`、`debug-report.md`、`verify-*.md`）存放於 `.runtime/debugger/<CASE-NAME>/`；**實際的程式碼修復動作直接修改原始程式碼檔案（例如 `apps/` 底下的真實檔案）**，不是把修復後的程式碼複製一份放到 `.runtime/` 目錄下——`.runtime/debugger/` 底下的檔案只記錄過程、根因、修改摘要與驗證結果，不是程式碼本體的存放位置。
- `CASE-NAME` 預設為 `<bug縮寫>-<YYYYMMDD>`；使用者指定名稱時優先使用。若問題源自某個 `dev-pilot` 計畫，建議採用 `<PLAN-NAME>-debug` 或類似命名，方便關聯回原計畫。
- 讀取或修改除錯計畫前，先確認 `.runtime/debugger/<CASE-NAME>/debug-plan.md` 存在。
- 不得臆測 bug 根因；必須有實際證據佐證（錯誤訊息、log、重現步驟、失敗測試輸出、或實際閱讀程式碼得到的依據）。無法重現或證據不足時，在 `debug-plan.md` 中明確標示「重現步驟待確認」，不得跳過直接猜測修法。
- 步驟狀態變更必須即時寫回 `debug-plan.md`，不得等整批完成後才更新。
- 狀態寫入優先：任何步驟狀態變更（尤其改為 `🔄 running`）必須作為獨立動作立即完成，不得與該步驟的實際除錯工作打包在同一次操作後才一併寫入，確保執行到一半被中斷時狀態本身仍可信。
- 一致性自檢：每次呼叫 `fix` 時，第一個動作必須是掃描 `debug-plan.md` 全部步驟狀態，並比對 `.runtime/debugger/<CASE-NAME>/` 目錄下實際存在的 `step-*-output.md` 清單，確認狀態與產出是否一致；若發現疑似中斷，依 dev-pilot 的〈執行續跑判定〉相同原則處理（見〈`fix`〉）。
- 允許的步驟狀態符號：`⬜ not_started`、`🔄 running`、`✅ done`、`❌ failed`、`⏸ interrupted`。
- 修改真實程式碼前，若專案為 git repo，先確認 `git status` 現況，避免除錯改動與其他未提交變更混淆；發現有無關的既有未提交變更時，向使用者說明後再繼續。
- 不得靜默宣稱「已解決」：`fix` 或 `verify` 若因環境限制無法實際驗證，一律列為驗證缺口並明確告知，不可假裝已確認通過。

## 時間戳

任何需要填寫時間或產生含時間的檔名時，必須先執行 PowerShell 取得真實系統時間，不得自行推估。

```powershell
Get-Date -Format "yyyy-MM-dd HH:mm"
Get-Date -Format "yyyyMMdd-HHmm"
```

使用情境包含：

- `debug-plan.md` 的建立時間、最後更新、步驟開始/完成時間
- `verify-<YYYYMMDD-HHmm>.md` 檔名

## 目錄結構

```text
.runtime/debugger/<CASE-NAME>/
  debug-plan.md
  step-001-output.md
  step-002-output.md
  debug-report.md
  verify-<YYYYMMDD-HHmm>.md
```

## `find`（找錯誤）

分析問題、定位根因，建立 `.runtime/debugger/<CASE-NAME>/debug-plan.md`。

參數：`<問題描述>`（可包含錯誤訊息、log、重現步驟、相關的 `dev-pilot` `PLAN-NAME`、`diagnose-*.md` 或 `code-reviewer` `report-*.md` 檔名等線索）

必要流程：

1. 蒐集現有證據：使用者提供的錯誤訊息、log、重現步驟。若問題描述提及某個 `dev-pilot` `PLAN-NAME`，讀取 `.runtime/dev-pilot/<PLAN-NAME>/plan.md` 與相關 `step-*-output.md`；若提及 `diagnose` 報告，讀取對應 `.runtime/dev-pilot/<PLAN-NAME>/diagnose-<step|all>-*.md`；若提及 `code-reviewer` 報告，讀取 `.runtime/code-reviewer/<PLAN-NAME>/report-*.md`。找不到對應檔案時明確告知使用者，不得臆測其內容。
2. 實際重現或分析問題：儘可能執行既有測試、重跑失敗指令、閱讀相關程式碼路徑，找出根因假設；無法重現時列為「重現步驟待確認」，並記錄已嘗試過的方法。
3. 產出根因分析：至少一個假設並附上佐證；若有多個可能根因，依可能性排序列出。
4. 依根因規劃除錯／修復步驟：拆成 2 到 8 個步驟，每步驟包含 `ID`、名稱、Agent、模式、依賴、狀態、Instructions、Output（欄位格式比照 `dev-pilot` `plan.md` 的步驟結構）。若牽涉多個檔案或高風險修改，應拆成更小的子步驟，降低中途中斷造成的損失範圍。
5. `CASE-NAME` 依〈共同規則〉決定。
6. 寫入 `debug-plan.md` 後，向使用者展示問題摘要、根因假設與除錯步驟，並等待確認；不得自動進入 `fix`。

`debug-plan.md` 最低必要欄位：

- `Case Name`
- 問題描述（症狀、影響範圍、觸發條件）
- 重現步驟（或「待確認」註記與已嘗試方法）
- 根因分析（假設 + 佐證，依可能性排序）
- 建立時間
- 最後更新
- 整體狀態
- 除錯步驟清單，每步驟含 Instructions 與 Output 區塊

## `modify`

調整既有 `.runtime/debugger/<CASE-NAME>/debug-plan.md`。

必要流程：

1. 讀取現有 `debug-plan.md`，掌握已完成、進行中、待執行與失敗步驟。
2. 檢查是否有對應的 `verify` 報告：掃描 `.runtime/debugger/<CASE-NAME>/` 目錄下的 `verify-*.md`。
   - **若存在且結論非「通過」**：取檔名時間戳最新的一份，讀取其發現內容，以此作為本次調整的主要依據，規劃對應的修正或補強步驟。使用者若同時提供修改描述，兩者一併納入，但 `verify` 報告內容優先於臆測；變更摘要中需註明依據哪一份 `verify` 報告。
   - **若不存在**：依使用者提供的修改描述調整計畫。
3. 產出「修改前 → 修改後」變更摘要。
4. 等待使用者確認後才寫回 `debug-plan.md`。
5. 寫回時更新「最後更新」時間。

保護規則：

- `✅ done` 步驟不得直接修改；若使用者堅持，先說明風險並請求二次確認。
- `🔄 running` 步驟修改前必須提示可能造成狀態不一致。
- 移除或插入步驟時，必須同步檢查並修正依賴關係，不能留下不存在的依賴。

## `fix`（除錯）

按 `debug-plan.md` 執行未完成步驟，直接修改程式碼。

參數：

- `manual`：預設。每個步驟完成後暫停，詢問繼續、重試、略過或中止。
- `auto`：每個步驟完成後自動進入下一步；失敗時仍必須暫停。

必要流程：

1. 讀取 `debug-plan.md`，列出待執行步驟、依賴與模式；依〈共同規則〉先做一致性自檢。若發現整體狀態或任一步驟狀態為 `🔄 running`，且無法確認是本次呼叫的延續，視為疑似中斷：檢查對應 `step-<NNN>-output.md` 是否存在且完整，缺失或不完整則將該步驟改為 `⏸ interrupted` 並註記證據，向使用者回報並提供選項（重跑／確認部分產出後接續／標記失敗跳過／改呼叫 `find` 重新分析），未取得決策前不得自動繼續。
2. 每步驟開始前，將狀態更新為 `🔄 running` 並記錄開始時間；此寫入必須先落地，才能開始該步驟的實際除錯工作。
3. 以該步驟指定的 Agent 角色視角執行 Instructions，實際修改原始程式碼檔案；步驟內部若含多個子任務，完成一個子任務即追加寫入 `step-<NNN>-output.md`，記錄修改了哪些檔案、修改內容摘要、對應到根因分析的哪一項假設，不等整個步驟結束才一次寫入。
4. 步驟完成後：
   - 更新 `debug-plan.md` 的 Output、狀態與完成時間。
   - 若執行中發現原本的根因假設有誤，須誠實記錄修正後的判斷，不得為了完成步驟而虛報成功。
5. 所有步驟完成後：
   - 執行可用的驗證手段（能重現原問題的指令、相關測試、build 或 lint），確認問題不再出現；無法執行時列為驗證缺口，不得假設已通過。
   - 產出 `.runtime/debugger/<CASE-NAME>/debug-report.md`。
   - 更新整體狀態。

`debug-report.md` 至少包含：

- Case Name
- 問題摘要
- 根因
- 修復內容（變更檔案清單＋各檔案修改摘要）
- 驗證結果（含使用的驗證方法；無法驗證的部分列為驗證缺口）
- 殘留風險／未盡事項
- 建議後續動作

執行約束：

- `sequential` 步驟必須等待所有依賴步驟 `✅ done`。
- `parallel` 且無未完成依賴的步驟，可以在同一輪一次性觸發。
- 任何步驟失敗都要記錄原因，狀態標為 `❌ failed`，並暫停等待使用者決策。
- `auto` 模式仍要在每步驟開始前簡短回報目前步驟，保持透明度。

## `verify`

對已完成 `fix` 的案例重新驗證，確認問題確實解決，不修改程式碼或 `debug-plan.md`。

必要流程：

1. 讀取 `debug-plan.md`、`debug-report.md`，確認宣稱的修復內容與已使用的驗證方式。
2. 實際重跑：原始重現步驟、失敗測試、相關測試套件，以及必要的 build 或 lint。
3. 比對「宣稱已修復」與「實際驗證結果」的落差；若有殘留問題或修復引入的新副作用，具體列出（檔案路徑、行為、預期與實際差異）。
4. 寫入 `.runtime/debugger/<CASE-NAME>/verify-<YYYYMMDD-HHmm>.md`，不覆蓋舊記錄。

`verify-*.md` 至少包含：

- Case Name
- 驗證時間
- 驗證方法
- 結果（通過／未通過／部分通過）
- 發現的問題（如有，具體到檔案與行為）
- 建議後續（結論通過可視為結案；未通過或部分通過時建議呼叫 `modify` 調整計畫後再次 `fix`）

## `status`

顯示 `CASE-NAME` 目前狀態，不修改任何檔案。

輸出內容：

- 問題描述摘要、目前整體狀態
- 各除錯步驟狀態
- 是否已有 `debug-report.md`
- 歷來 `verify-*.md` 清單與最新一筆結論
- 最後更新時間

## Agent 指派

| 角色 | 用途 |
|------|------|
| `sw-developer` | 除錯與修復程式碼實作 |
| `qc-qa` | 驗證方法設計、通過/不通過裁定 |
| `sw-expert` | 複雜或架構層級問題的根因分析 |
| `llm-developer` | LLM/Agent 相關程式碼的除錯與修復 |
| `cloud-developer` | 雲端整合、外部 API、部署相關問題的除錯與修復 |

其餘角色需求可比照 `dev-pilot`〈Agent 指派〉表格援用；若任務不符合既有角色，可在步驟中自訂角色描述。

## 與 dev-pilot 的銜接

- `debugger` 專門處理 `dev-pilot` 實作後（或任何其他情境）發現的 bug 除錯，不是 `dev-pilot` 的子指令，`dev-pilot execute` 完成後不會自動觸發 `debugger`，需使用者主動呼叫 `/debugger find`。
- 若 bug 源自某個 `dev-pilot` 計畫執行失敗或 `diagnose` 報告，`find` 會優先讀取對應 `plan.md`／`step-*-output.md`／`diagnose-*.md` 作為根因分析的線索，見〈`find`〉流程第 1 步。
- 若 bug 源自 `code-reviewer` 的 finding，可在 `find` 的問題描述中指出對應 `report-*.md` 檔名，`find` 會讀取該報告內容作為根因分析依據。
- `fix` 完成後，建議視需要另外呼叫 `/code-reviewer run <PLAN-NAME>` 或 `/qc-qa` 對修復後的程式碼做獨立的品質／驗收複查；`debugger` 的 `verify` 只聚焦「原問題是否確實解決」，不是全面 code review，兩者互補、非取代關係。
- 若除錯過程中發現原本 `dev-pilot` 計畫本身需要調整（例如發現需求理解有誤、遺漏的步驟），由使用者另外呼叫 `/dev-pilot modify <PLAN-NAME>` 調整原計畫；`debugger` 不會直接修改 `dev-pilot` 的 `plan.md`。

## 版本與備份機制

本 SKILL 的版本資訊固定記錄於 `SKILL.md` frontmatter 的 `version`（語意化版本 MAJOR.MINOR.PATCH）與 `updated`（`YYYY-MM-DD`）欄位，是版本的唯一事實來源。此機制適用於定義 SKILL 行為的 `SKILL.md`／`README.md`，不包含 `.runtime/debugger/` 等執行期資料。**任何修改 `SKILL.md` 或 `README.md` 內容之前**，必須依下列順序處理，不可只改內容而略過備份與版本更新：

1. 取得目前系統時間（PowerShell，見〈時間戳〉）。
2. 將修改前的完整 `SKILL.md`、`README.md`（僅備份實際有變動的檔案）複製到 `versions/` 子目錄，檔名格式：
   - `versions/SKILL-v<舊版本號>-<YYYYMMDD>.md`
   - `versions/README-v<舊版本號>-<YYYYMMDD>.md`
   - 已存在同名備份檔時，於檔名加上 `-<HHmm>` 區分，不得覆蓋既有備份。
3. 修改正式檔案內容。
4. 依變更幅度遞增版本號：
   - **PATCH**（如 `1.0.0` → `1.0.1`）：措辭修正、錯字、報告格式微調，不影響指令行為。
   - **MINOR**（如 `1.0.0` → `1.1.0`）：新增或調整流程步驟、新增指令參數、擴充判定基準，但既有指令介面與目錄結構相容。
   - **MAJOR**（如 `1.x.x` → `2.0.0`）：SKILL 名稱、指令介面或 `.runtime/debugger/<CASE-NAME>/` 目錄結構的重大變更，可能破壞既有使用方式。
5. 更新 `SKILL.md` frontmatter 的 `version` 與 `updated`。
6. 於 `CHANGELOG.md` 頂部新增一筆版本紀錄（格式見該檔案），既有歷史紀錄不得刪除或覆寫。
7. 依〈與其他 SKILL 目錄的同步〉，將更新後的 `SKILL.md`、`README.md`、`CHANGELOG.md`、`versions/` 同步複製到其餘四個 Agent 的 skills 目錄，保持五份內容完全一致。

## 與其他 SKILL 目錄的同步

新增或修改本 SKILL（包含本次建立）後，皆須將整個 `debugger/` 目錄（`SKILL.md`、`README.md`、`CHANGELOG.md`、`versions/`）同步複製到以下五個目錄，維持內容完全一致（依 `AGENTS.md`〈SKILL的更新〉規則，五個目錄皆須同步，不只使用者當次提及的目錄）：

```
.agent/skills/debugger/
.claude/skills/debugger/
.cline/skills/debugger/
.codex/skills/debugger/
.xyber/skills/debugger/
```

`.runtime/debugger/` 屬各次除錯作業產出的執行期資料，不在同步範圍內。

## 溝通

- 回覆使用繁體中文。
- `find` 完成後先給問題摘要與根因假設，再列除錯步驟，等待確認，不自動進入 `fix`。
- `fix` 執行中要明確說明目前步驟、狀態與下一步；發現與根因假設不符時要誠實回報並記錄，不能為了完成步驟而虛報成功。
- 驗證缺口誠實揭露，不可宣稱「已解決」但實際未驗證。
- 失敗或發現新問題時不要靜默處理；記錄原因、影響範圍與可選後續行動。
