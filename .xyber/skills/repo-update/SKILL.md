---
name: repo-update
description: Repo 現況同步助手，掃描本 Repo（apps/、docs/、skills 目錄、AGENTS.md 等）目前狀態，將差異內容與時間紀錄追加寫入 .runtime/repo-update/ 底下的差異紀錄檔，並同步更新對應的 README.md 反映最新現況；亦支援針對 apps/ 底下指定 App 單獨執行同一套流程，並可依該 App 既有差異紀錄產生包含新版功能說明的 RELEASE-NOTES.md。
version: 1.2.0
updated: 2026-09-13
triggers:
  - "repo-update"
  - "/repo-update"
  - "更新 repo"
  - "更新 readme"
  - "同步 repo 狀態"
  - "repo 現況更新"
  - "更新 app readme"
  - "release notes"
  - "產生 release notes"
  - "發布說明"
---

# repo-update：Repo 現況同步助手

`repo-update` 扮演負責維護 Repo 現況文件的角色，定期或依需求掃描本 Repo 實際結構與內容（`apps/`、`docs/`、各 Agent 的 `skills` 目錄、`AGENTS.md` 等），找出與上次記錄之間的差異，並完成兩件事：

1. 將本次差異內容與更新時間，以新版本條目追加寫入差異紀錄檔（歷史版本全部保留，不覆蓋）。
2. 依掃描結果更新對應的 `README.md` 中「反映現況」的章節，使其與實際狀態一致。

**SKILL 版本**：`v1.2.0`（更新日期：2026-09-13）。版本號與更新日期為本檔案 frontmatter 的 `version` / `updated` 欄位，任何修改都必須依〈版本與備份機制〉更新，不得只改內容不改版本。

本 SKILL 支援兩種範圍（Scope），指令語法相同、只差是否帶 `<APP-NAME>`：

| 範圍 | 觸發方式 | 差異紀錄檔 | 同步對象 README |
|------|----------|------------|------------------|
| Repo 全域 | 不帶 `<APP-NAME>` | `.runtime/repo-update/repo-update.md` | 根目錄 `README.md` |
| 指定 App | 帶 `<APP-NAME>`（對應 `apps/<APP-NAME>`） | `.runtime/repo-update/repo-update_<APP-NAME>.md` | `apps/<APP-NAME>/README.md` |

兩種範圍的差異紀錄檔皆存放於同一個 `.runtime/repo-update/` 目錄下（`repo-update` 為本 SKILL 名稱），僅檔名不同；只有同步對象的 `README.md` 位置不同（Repo 全域在根目錄，指定 App 在該 App 目錄下）。

兩種範圍的差異紀錄各自獨立累積版本號，互不影響；`<APP-NAME>` 必須是 `apps/` 底下實際存在的子目錄名稱。

## 指令

```
/repo-update help [scan|update|status|release]
/repo-update scan [<APP-NAME>]
/repo-update update [<APP-NAME>]
/repo-update status [<APP-NAME>]
/repo-update release <APP-NAME>
```

| 子指令 | 目的 | 是否寫入檔案 |
|--------|------|--------------|
| `help` | 顯示語法、參數與典型流程摘要 | 否 |
| `scan [<APP-NAME>]` | 掃描 Repo 全域或指定 App 現況，預覽與上次記錄的差異，供使用者確認 | 否 |
| `update [<APP-NAME>]` | 掃描現況、將差異寫入對應差異紀錄檔的新版本、同步更新對應 `README.md` | 是 |
| `status [<APP-NAME>]` | 顯示上次更新時間、版本號，以及自上次以來是否偵測到未記錄的變化 | 否 |
| `release <APP-NAME>` | 彙整該 App 既有差異紀錄檔中尚未發布的版本，改寫為新版功能說明後連同異動明細，追加寫入 `apps/<APP-NAME>/RELEASE-NOTES.md` | 是 |

使用者只說「更新一下 repo 現況」「同步 README」等未指定子指令且未指名 App 的請求，視同 Repo 全域的 `update`；若使用者指名某個 App（例如「更新 llm-gateway 的 README」），視同 `update <APP-NAME>`；若使用者要求「產生 <APP-NAME> 的 release notes」「幫 <APP-NAME> 發版說明」，視同 `release <APP-NAME>`。

`release` 為指定 App 專屬子指令，`<APP-NAME>` 為必填參數，不支援 Repo 全域的 `/repo-update release`（不帶 `<APP-NAME>`）。

## 共同規則

- Repo 全域範圍：差異紀錄固定存放於 `.runtime/repo-update/repo-update.md`；現況同步對象固定為根目錄 `README.md`，不得改放至其他子目錄。
- 指定 App 範圍：差異紀錄固定存放於 `.runtime/repo-update/repo-update_<APP-NAME>.md`；現況同步對象固定為 `apps/<APP-NAME>/README.md`，不得寫入根目錄檔案。
- `release <APP-NAME>` 僅支援指定 App 範圍，`<APP-NAME>` 為必填；輸出對象固定為 `apps/<APP-NAME>/RELEASE-NOTES.md`，內容僅彙整自 `.runtime/repo-update/repo-update_<APP-NAME>.md` 既有差異紀錄，不另行掃描現況、不臆測差異摘要以外的資訊；每筆條目的「新版功能說明」段落可將差異摘要改寫為功能導向敘述，「異動明細」段落則不得改寫差異摘要文字，須逐字保留（見〈release <APP-NAME>〉流程與〈RELEASE-NOTES.md 檔案結構〉）。
- `<APP-NAME>` 必須對應 `apps/` 底下實際存在的子目錄；找不到對應目錄時，先列出 `apps/` 現有子目錄供使用者確認拼字，不可自行建立新的 App 目錄或臆測使用者想指的是哪一個。
- 各差異紀錄檔（`repo-update.md`、每個 `repo-update_<APP-NAME>.md`）皆採「只增不改」原則：每次 `update` 產生一筆新版本紀錄（v1、v2、v3……各自獨立遞增），既有歷史紀錄不得刪除或覆寫，僅可在頂部「快照資訊」區塊更新比對基準供下次使用。
- 不得憑空臆測差異內容。若某項變化無法確認屬於新增／修改／刪除，或檔案內容有變但語意不明，需如實標示「無法確認變化性質，僅記錄檔案有異動」，不可自行歸類。
- 對應 `README.md` 的更新範圍僅限於「反映現況」的章節（見〈README.md 同步章節規則〉／〈apps/<APP-NAME>/README.md 同步章節規則〉）；使用者手寫的敘述性文案（如專案願景、行銷文字）除非使用者主動要求，不主動覆寫，僅在該章節明顯空白或已過時（例如引用了不存在的 App／路徑／模組）時提示或補上骨架。
- 每次 `update` 前後皆以 PowerShell 取得真實系統時間，不得自行推估（見〈時間戳〉）。

## 時間戳

任何需要填寫時間或產生含時間的紀錄時，必須先執行 PowerShell 取得真實系統時間，不得自行推估。

```powershell
Get-Date -Format "yyyy-MM-dd HH:mm"
```

使用情境：`repo-update.md` 每筆版本紀錄的時間戳、`README.md`「最後同步時間」欄位。

## 差異比對基準

掃描前先判斷比對範圍（Repo 全域 或 `apps/<APP-NAME>`）與是否有版本控管，比對方式不同。

### Repo 全域範圍

比對依據的差異紀錄檔固定為 `.runtime/repo-update/repo-update.md`。

#### 有 git 版本控管時

1. 執行 `git rev-parse --is-inside-work-tree` 確認。
2. 讀取 `.runtime/repo-update/repo-update.md` 頂部「快照資訊」記錄的上次比對 commit hash。
   - 有記錄：執行 `git diff --stat <上次 hash>..HEAD` 與 `git log --oneline <上次 hash>..HEAD` 取得檔案異動清單與提交摘要。
   - 無記錄（首次執行）：以目前 `HEAD` 建立首次快照，差異摘要記為「首次建立快照，以下為目前 Repo 結構概況」。
3. 本次比對後的新 commit hash 更新回「快照資訊」區塊。

#### 無 git 版本控管時（例如本 Repo 目前狀態）

1. 掃描目前 `apps/`、`docs/`、各 Agent 的 `skills`（`.agent`、`.claude`、`.cline`、`.codex`、`.xyber` 底下的 `skills`）、`AGENTS.md`、`README.md` 章節內容，整理成結構化清單（App 名稱、SKILL 名稱、docs 檔案清單等）。
2. 與 `.runtime/repo-update/repo-update.md` 頂部「快照資訊」中記錄的「上次快照重點」逐項比對，找出新增／移除／疑似修改的項目。
3. 內容層級的修改（例如某檔案文字內容變動但結構未變）僅能標示「內容可能已更新，建議人工確認」，不可宣稱具體差異，因為缺乏 diff 依據。
4. 本次掃描結果整理後的重點清單，覆寫回「快照資訊」的「上次快照重點」，供下次比對使用。

### 指定 App 範圍（`apps/<APP-NAME>`）

1. 確認 `apps/<APP-NAME>` 目錄存在；不存在則中止並列出 `apps/` 現有子目錄供使用者確認。
2. 判斷該 App 目錄是否為獨立的 git 子倉庫：於 `apps/<APP-NAME>` 執行 `git rev-parse --is-inside-work-tree`。
   - 是（該 App 有自己的 `.git`）：讀取 `repo-update_<APP-NAME>.md` 頂部「快照資訊」記錄的上次比對 commit hash，比對方式同〈Repo 全域範圍〉的 git 分支，但範圍僅限該 App 目錄內。
   - 否（沿用根目錄或無版本控管）：掃描範圍限縮在 `apps/<APP-NAME>` 內部，整理該目錄下的子目錄與關鍵檔案清單（例如 `frontend/`、`gateway/`、`tests/`、`config/`、`data/`、`pyproject.toml`、`requirements.txt`、`package.json`、既有 `README.md` 章節等，實際項目依該 App 真實結構為準，不得套用固定範本硬套）。
3. 與 `repo-update_<APP-NAME>.md` 頂部「快照資訊」中記錄的「上次快照重點」逐項比對，找出新增／移除／疑似修改的項目；內容層級修改同樣僅能標示「內容可能已更新，建議人工確認」。
4. 本次掃描結果整理後的重點清單，覆寫回該檔案「快照資訊」的「上次快照重點」，供下次比對使用。
5. 不掃描 `apps/<APP-NAME>` 以外的目錄，也不將結果併入 Repo 全域的 `.runtime/repo-update/repo-update.md`／根目錄 `README.md`。

## `scan [<APP-NAME>]`

唯讀掃描，不寫入任何檔案。帶 `<APP-NAME>` 時僅針對 `apps/<APP-NAME>` 做掃描，不涉及其他 App 或根目錄項目；掃描結果作為使用者判斷是否要執行 `/repo-update update <APP-NAME>`、以及 `update <APP-NAME>` 實際寫入哪些差異內容的參考依據，本身不會觸發寫入。

流程：

1. 判斷範圍：未帶 `<APP-NAME>` 為 Repo 全域；帶 `<APP-NAME>` 則先確認 `apps/<APP-NAME>` 存在。
2. 依〈差異比對基準〉對應範圍的比對方式執行掃描。
3. 整理差異摘要：Repo 全域依類別分組（Apps／Skills／Docs／根目錄文件／其他）；指定 App 則依該 App 內部結構分組（例如目錄結構變化／相依套件變化／其他）。
4. 顯示摘要供使用者確認，並提示對應的下一步指令（Repo 全域提示 `/repo-update update`；指定 App 提示 `/repo-update update <APP-NAME>`）。

## `update [<APP-NAME>]`

正式寫入版本紀錄並同步對應 `README.md`。

必要流程：

1. 判斷範圍：未帶 `<APP-NAME>` 為 Repo 全域；帶 `<APP-NAME>` 則先確認 `apps/<APP-NAME>` 存在，不存在則中止並提示使用者確認名稱。
2. 依〈差異比對基準〉對應範圍的比對方式執行掃描，取得差異摘要。
3. 取得目前系統時間（PowerShell）。
4. 決定差異紀錄檔與版本號：
   - Repo 全域：讀取 `.runtime/repo-update/repo-update.md` 目前最新版本號，決定本次版本號（+1；檔案或目錄不存在則建立並從 v1 開始）。
   - 指定 App：讀取 `.runtime/repo-update/repo-update_<APP-NAME>.md` 目前最新版本號，決定本次版本號（+1；檔案或目錄不存在則建立並從 v1 開始）。
5. 將本次差異摘要以新版本條目追加寫入對應差異紀錄檔（格式見〈repo-update.md 檔案結構〉／〈repo-update_<APP-NAME>.md 檔案結構〉），並更新該檔頂部「快照資訊」（比對基準、上次快照重點、最後更新時間）。
6. 依掃描結果更新對應 `README.md`：
   - Repo 全域：依〈README.md 同步章節規則〉更新根目錄 `README.md`。
   - 指定 App：依〈apps/<APP-NAME>/README.md 同步章節規則〉更新 `apps/<APP-NAME>/README.md`；該檔不存在時先建立最小骨架（標題 + 待補章節），再套用同步規則。
   找不到對應章節時於合理位置新增，不得整份文件重寫或刪除使用者既有的其他章節。
7. 回報本次更新摘要給使用者：範圍（Repo 全域 或 `<APP-NAME>`）、新版本號、差異重點、README.md 實際修改了哪些章節。

## `status [<APP-NAME>]`

顯示現況，不修改任何檔案。

輸出內容：

- 未帶 `<APP-NAME>`：`.runtime/repo-update/repo-update.md` 最新版本號與最後更新時間（檔案不存在時明確告知「尚未執行過 update」）；重新掃描 Repo 全域現況並與「上次快照重點」比對，提示是否有未記錄的變化。
- 帶 `<APP-NAME>`：`.runtime/repo-update/repo-update_<APP-NAME>.md` 最新版本號與最後更新時間（檔案不存在時明確告知「此 App 尚未執行過 update」）；重新掃描該 App 現況並比對，提示是否有未記錄的變化。
- 若偵測到未記錄的變化，提示使用者可執行對應的 `/repo-update update` 或 `/repo-update update <APP-NAME>`。

## `release <APP-NAME>`

彙整該 App 既有差異紀錄，產生／更新對外可讀的 `apps/<APP-NAME>/RELEASE-NOTES.md`。僅支援指定 App 範圍，不支援 Repo 全域（無 `/repo-update release` 不帶 `<APP-NAME>` 的用法）。

必要流程：

1. 確認 `apps/<APP-NAME>` 存在；不存在則中止並列出 `apps/` 現有子目錄供使用者確認名稱。
2. 讀取 `.runtime/repo-update/repo-update_<APP-NAME>.md`；若檔案不存在或尚無任何版本紀錄，中止並提示使用者先執行 `/repo-update update <APP-NAME>`——Release Notes 完全彙整自既有差異紀錄，沒有紀錄就沒有內容可產生。
3. 讀取 `apps/<APP-NAME>/RELEASE-NOTES.md`（若存在），找出目前已寫入的最新版本號（例如已寫到 v3）；不存在則視為尚未寫入任何版本。
4. 比對 `repo-update_<APP-NAME>.md`「更新歷程」中版本號大於 Release Notes 目前最新版本號的所有版本條目（可能一次涵蓋多筆，例如上次 release 到 v3、這次差異紀錄已累積到 v5，則一次處理 v4、v5）。
   - 若沒有更新的版本（差異紀錄最新版本號 ≤ Release Notes 已記錄的最新版本號），中止並告知使用者「目前無新版本可供 release，最新已是 v<N>」。
5. 取得本次 release 標示用的套件版號：於 `apps/<APP-NAME>` 下尋找版號來源檔案，涵蓋兩種格式（含子目錄，例如 `electron/package.json`、`frontend/package.json`、`backend/pyproject.toml`，但排除 `node_modules/`、`.venv/`、`venv/` 等相依套件或虛擬環境目錄底下的檔案）：
   - **Node.js 專案**：`package.json` 的 `version` 欄位。
   - **Python 專案**：`pyproject.toml` 的 `version` 欄位，優先讀取 `[project]` 區塊（PEP 621 格式）；找不到時再讀取 `[tool.poetry]` 區塊（Poetry 格式）。兩者皆無 `version` 欄位時，視同該檔案未提供版號，不計入。
   - 兩種格式合併視為同一套「App 內版號來源清單」：
     - 恰好找到一個（不論是 `package.json` 或 `pyproject.toml`）時，讀取其 `version` 欄位作為本次版號。
     - 找到多個時（例如前端 `package.json` 與後端 `pyproject.toml` 同時存在，代表前後端各自獨立維護版號），列出各檔案路徑與其 `version` 值，不可自行擇一、合併或臆測何者為準，於本次所有 Release Notes 條目與回報時原樣列出全部。
     - 一個都找不到時，本次不標示套件版號。
   此版號僅反映執行 `release` 當下版號來源檔案的內容；`repo-update` 未對 App 的 `package.json`／`pyproject.toml` 做歷史版本追蹤，無法回推每筆差異紀錄版本當時對應的套件版號，因此本次一併處理的所有版本條目（例如 v4、v5）皆套用同一份當下讀到的版號。
6. 將每筆待處理的版本條目轉寫為一則 Release Notes 條目：版本編號直接沿用差異紀錄檔的版本號（差異紀錄 v4 對應 Release Notes 條目即為 v4），標題格式見〈RELEASE-NOTES.md 檔案結構〉（有取得套件版號時附加於標題末尾）；條目內容分為兩段：
   - **新版功能說明**：將該版本「差異摘要」的每一項條列，改寫為對外可讀、功能導向的敘述（例如差異摘要「新增 SKILL：repo-update」改寫為「新增 repo-update 現況同步功能」），僅可調整語氣與敘述角度，不得新增差異摘要中未出現的資訊，也不得自行歸類「重大變更」「亮點」等未經記錄的判斷；若該版本差異摘要標示「無法確認變化性質，僅記錄檔案有異動」，新版功能說明原樣沿用該敘述，不得改寫為看似明確的功能描述。
   - **異動明細**：原樣列出該版本「差異摘要」的條列內容，不改寫、不精簡，作為新版功能說明的原始依據與可追溯來源。
   本次涵蓋多筆差異紀錄版本時，仍各自獨立列為個別 Release Notes 條目（各自包含新版功能說明與異動明細兩段），不合併為同一則，以維持與差異紀錄一對一可追溯。
7. 取得目前系統時間（PowerShell），作為本次寫入 Release Notes 的時間戳。
8. 以「新版本在最上方」的方式追加寫入 `apps/<APP-NAME>/RELEASE-NOTES.md`（格式見〈RELEASE-NOTES.md 檔案結構〉）；檔案不存在時先建立最小骨架（標題 + 說明句）再寫入。
9. 回報使用者：本次彙整了差異紀錄的哪些版本（例如 v4、v5）、本次標示的套件版號（或說明找不到／找到多個版號來源檔案的情況）、寫入 `apps/<APP-NAME>/RELEASE-NOTES.md` 的條目數量。

規則：

- Release Notes 內容純粹彙整自 `repo-update_<APP-NAME>.md` 既有差異摘要文字，不得新增未記錄的內容、或臆測「亮點」「重大變更」等分類；「新版功能說明」段落僅可對差異摘要既有條列做語氣與敘述角度的改寫（技術異動 → 功能導向敘述），不得引入差異摘要以外的新資訊；「異動明細」段落則需原樣保留差異摘要文字，不得改寫或精簡。若差異摘要本身標示「無法確認變化性質，僅記錄檔案有異動」，該筆內容於新版功能說明與異動明細中皆原樣保留該敘述，不得改寫為看似明確的功能描述。
- 標題附加的版號屬於「執行 release 當下的套件版號」快照（來源為 `package.json` 或 `pyproject.toml`），非差異摘要內容本身，不受〈差異比對基準〉的掃描限制約束，但同樣不得臆測——找不到或有多個時依上述流程 5 如實處理，不可自行編造或猜測版號。
- `RELEASE-NOTES.md` 同樣採「只增不改」原則：既有條目不得刪除或覆寫，僅能在最上方追加新版本區塊。
- `release <APP-NAME>` 本身不執行掃描、不比對現況、不寫入 `repo-update_<APP-NAME>.md`；除讀取 `package.json`／`pyproject.toml` 版號外，純粹讀取既有差異紀錄檔並轉寫為 Release Notes。若使用者想涵蓋最新變動，需先執行 `/repo-update update <APP-NAME>`，再執行 `/repo-update release <APP-NAME>`。
- 不支援 Repo 全域的 release；若使用者想了解整個 Repo 的異動，請改參閱 `.runtime/repo-update/repo-update.md`。

## repo-update.md 檔案結構

存放路徑：`.runtime/repo-update/repo-update.md`（`repo-update` 為本 SKILL 名稱，固定不變）。

```markdown
# Repo Update Log

紀錄每次執行 `/repo-update update` 偵測到的 Repo 現況差異，作為 README.md 更新的追蹤依據。

## 快照資訊（供下次比對使用）
- 最後更新時間：2026-08-02 14:30
- 比對基準：git commit `abcd123` ／ 結構快照（無 git 版本控管）
- 上次快照重點：apps（1）：llm-gateway；skills（14 項，5 個 Agent 目錄同步）；docs（...）

## 更新歷程（新版本在最上方）

### v2 — 2026-08-02 14:30
**比對基準**：結構快照（前次於 2026-07-31 10:00）
**差異摘要**：
- 新增 SKILL：repo-update（已同步至 .agent／.claude／.cline／.codex／.xyber）
- 其餘 apps／docs 無偵測到變化

**README.md 同步結果**：更新「已建置 SKILL」章節

### v1 — 2026-07-31 10:00
**比對基準**：首次建立快照
**差異摘要**：
- 首次記錄，目前 apps（1）：llm-gateway；skills（13 項）；docs（2 個檔案）

**README.md 同步結果**：新增「Repo 現況」相關章節骨架
```

## repo-update_<APP-NAME>.md 檔案結構

存放路徑：`.runtime/repo-update/repo-update_<APP-NAME>.md`（`repo-update` 為本 SKILL 名稱，固定不變；`<APP-NAME>` 替換為實際 App 目錄名稱）。與同目錄下 Repo 全域的 `repo-update.md` 格式相同，僅差在快照內容聚焦於單一 App：

```markdown
# App Update Log: llm-gateway

紀錄每次執行 `/repo-update update llm-gateway` 偵測到的 apps/llm-gateway 現況差異，作為該 App README.md 更新的追蹤依據。

## 快照資訊（供下次比對使用）
- 最後更新時間：2026-08-02 15:10
- 比對基準：git commit `ef01234`（apps/llm-gateway 獨立子倉庫）／ 結構快照（無 git 版本控管）
- 上次快照重點：主要模組：gateway、frontend；相依設定：pyproject.toml、requirements.txt；測試：tests/、test_smoke.py

## 更新歷程（新版本在最上方）

### v1 — 2026-08-02 15:10
**比對基準**：首次建立快照
**差異摘要**：
- 首次記錄，目前結構：gateway/、frontend/、config/、data/、tests/、pyproject.toml、requirements.txt、start.bat

**README.md 同步結果**：更新 apps/llm-gateway/README.md「目前結構」「相依套件」「最後同步時間」章節
```

## RELEASE-NOTES.md 檔案結構

存放路徑：`apps/<APP-NAME>/RELEASE-NOTES.md`。由 `/repo-update release <APP-NAME>` 產生與追加，版本編號與 `repo-update_<APP-NAME>.md` 的版本號一致。標題格式為 `## v<N> — <時間戳>`；恰好找到唯一版號來源檔案（`package.json` 或 `pyproject.toml`）時附加套件版號，格式依來源檔案類型而定：`## v<N> — <時間戳>（package.json: <version>）` 或 `## v<N> — <時間戳>（pyproject.toml: <version>）`。每筆版本條目固定包含「新版功能說明」「異動明細」兩個子段落（子標題固定為 `**新版功能說明**` 與 `**異動明細**`）：

```markdown
# Release Notes: llm-gateway

本文件彙整自 `.runtime/repo-update/repo-update_llm-gateway.md` 的差異紀錄，版本編號與該檔一致，作為對外發布說明使用。

## v5 — 2026-08-05 16:20（package.json: 1.2.0）
**新版功能說明**
- 新增 /v1/embeddings 端點，支援向量嵌入功能
- 更新相依套件版本

**異動明細**
- 新增 gateway 端點 /v1/embeddings
- 更新 requirements.txt 相依套件版本

## v4 — 2026-08-03 09:10（package.json: 1.2.0）
**新版功能說明**
- 修正登入逾時問題，改善前端登入流程穩定性

**異動明細**
- 修正 frontend 登入流程逾時問題
```

找不到任何版號來源檔案（`package.json`／`pyproject.toml` 皆無，或有檔案但無 `version` 欄位）時，標題不附加版號，維持 `## v<N> — <時間戳>`；找到多個版號來源檔案且無法判斷何者為準時（例如前端 `package.json` 與後端 `pyproject.toml` 並存），於標題後改列全部檔案路徑與版號，例如 `## v5 — 2026-08-05 16:20（版號待確認：frontend/package.json@0.9.0、backend/pyproject.toml@0.1.0）`。

## README.md 同步章節規則

適用範圍：根目錄 `README.md`（Repo 全域 `update`）。

| 章節 | 資料來源 | 更新規則 |
|------|----------|----------|
| 專案結構總覽 | `apps/`、`docs/`、`skills` 目錄實際掃描結果 | 列出各目錄下實際存在的項目；不得列出已不存在的項目 |
| 目前已建置的 Agent App | 掃描 `apps/*` | 每個子專案列一行，含名稱與該子專案 `README.md` 連結（若存在） |
| 已建置 SKILL 一覽 | 掃描任一 Agent 的 `skills` 目錄（五個目錄內容應一致，取一份列出即可） | 列出 SKILL 名稱與一行用途摘要（取自各 SKILL.md 的 `description`） |
| 相關文件 | 固定連結 | 至少包含 `AGENTS.md`、`.runtime/repo-update/repo-update.md` |
| 最後同步時間 | 本次 `update` 執行時間 | 更新為本次掃描完成的時間 |

其餘章節（例如專案簡介文案）非本 SKILL 維護範圍，除非使用者明確要求修改。

## apps/<APP-NAME>/README.md 同步章節規則

適用範圍：`apps/<APP-NAME>/README.md`（指定 App 的 `update <APP-NAME>`）。

| 章節 | 資料來源 | 更新規則 |
|------|----------|----------|
| 目前結構 | 掃描 `apps/<APP-NAME>` 底下的子目錄與關鍵檔案 | 列出實際存在的子目錄（如 `frontend/`、`gateway/`、`tests/`、`config/`、`data/`）與角色簡述；不得列出已不存在的項目 |
| 相依套件／執行方式 | `package.json`、`pyproject.toml`、`requirements.txt`、啟動腳本（如 `start.bat`）等實際存在的檔案 | 依實際偵測到的檔案列出對應的安裝／啟動指令，未偵測到的技術棧不得憑空補上 |
| 測試 | 掃描 `tests/` 目錄或測試設定檔（如 `pytest.ini`、`test_*.py`） | 列出測試指令或測試檔案位置；找不到測試相關檔案時如實標示「尚未偵測到測試」 |
| 最後同步時間 | 本次 `update <APP-NAME>` 執行時間 | 更新為本次掃描完成的時間 |

該 App 若原本沒有 `README.md`，先建立最小骨架（App 名稱標題 + 上述章節），再套用同步規則；不得複製其他 App 的內容當作預設文案。其餘章節（如該 App 的產品定位、對外簡介文案）非本 SKILL 維護範圍，除非使用者明確要求修改。

## 版本與備份機制

本 SKILL 的版本資訊固定記錄於 `SKILL.md` frontmatter 的 `version`（語意化版本 MAJOR.MINOR.PATCH）與 `updated`（`YYYY-MM-DD`）欄位，是版本的唯一事實來源。**任何修改 `SKILL.md` 內容之前**，必須依下列順序處理，不可只改內容而略過備份與版本更新：

1. 取得目前系統時間（PowerShell，見〈時間戳〉）。
2. 將修改前的完整 `SKILL.md` 複製到同目錄 `versions/` 子目錄，檔名格式：`versions/SKILL-v<舊版本號>-<YYYYMMDD>.md`；已存在同名備份檔時，於檔名加上 `-<HHmm>` 區分，不得覆蓋既有備份。
3. 修改正式 `SKILL.md` 內容。
4. 依變更幅度遞增版本號：
   - **PATCH**（如 `1.0.0` → `1.0.1`）：措辭修正、錯字、格式微調，不影響指令行為或既有檔案格式。
   - **MINOR**（如 `1.0.0` → `1.1.0`）：新增或調整規則細節、擴充差異紀錄檔／README.md／RELEASE-NOTES.md 的欄位或格式（例如本次為 `release` 新增 `package.json` 版號標示），但既有指令介面（`scan`／`update`／`status`／`release`）與檔案存放路徑相容。
   - **MAJOR**（如 `1.x.x` → `2.0.0`）：SKILL 名稱、指令介面、差異紀錄檔或 Release Notes 檔案結構的重大變更，可能破壞既有使用方式或既有已產生的檔案格式。
5. 更新 `SKILL.md` frontmatter 的 `version` 與 `updated`，並同步更新本檔案標題下方的〈SKILL 版本〉提示行。
6. 於同目錄 `CHANGELOG.md` 頂部新增一筆版本紀錄（格式見該檔案），既有歷史紀錄不得刪除或覆寫。
7. 依〈與其他 SKILL 目錄的同步〉，將更新後的 `SKILL.md`、`CHANGELOG.md`、`versions/` 同步複製到其餘四個 Agent 的 skills 目錄，保持五份內容完全一致。

`CHANGELOG.md`、`versions/` 皆存放於 `.claude/skills/repo-update/`（及其餘四個 Agent 目錄的對應路徑）下，與 `SKILL.md` 同層級，屬本 SKILL 自身的版本管理檔案，不屬於 `scan`／`update` 掃描或同步的 Repo 現況資料（不會被誤認成 App 或 docs 內容處理）。

## 與其他 SKILL 目錄的同步

`repo-update` 本身以及所有作業內容不涉及需求分析或開發計畫，純粹是 Repo 現況文件的維護工具，與 `req-analyst`、`dev-pilot` 無直接銜接關係。

新增或修改任何 SKILL（包含 `repo-update` 自身）後，皆須將該 SKILL 目錄下的檔案（對 `repo-update` 而言即 `SKILL.md`、`CHANGELOG.md`、`versions/`）同步複製到以下五個目錄，維持內容完全一致：

```
.agent/skills/<SKILL-NAME>/
.claude/skills/<SKILL-NAME>/
.cline/skills/<SKILL-NAME>/
.codex/skills/<SKILL-NAME>/
.xyber/skills/<SKILL-NAME>/
```

## Usage Note（使用注意事項）

- `repo-update.md`（Repo 全域）與每個 `repo-update_<APP-NAME>.md`（指定 App）皆存放於 `.runtime/repo-update/` 目錄下，不在檔案根目錄；只有它們各自對應的 `README.md` 才在根目錄／`apps/<APP-NAME>/` 底下。若在根目錄找不到 `repo-update.md`，屬正常現象，請至 `.runtime/repo-update/` 查閱。
- 建議在完成一批明顯的 Repo 變動後（新增／移除 App、新增／修改 SKILL、docs 大幅調整）才執行 `/repo-update update`，避免瑣碎變動也產生一筆版本紀錄，造成 `.runtime/repo-update/repo-update.md` 過於雜訊化。
- 日常檢查是否有未記錄的變化，先用唯讀的 `/repo-update status` 或 `/repo-update scan`，確認有實質差異後再執行 `/repo-update update` 正式寫入。
- 本 Repo 目前根目錄未啟用 git 版本控管，差異比對採〈無 git 版本控管〉的結構快照方式，內容層級的差異（檔案文字微調）無法逐行比對，只能標示「內容可能已更新」；若之後根目錄改為 git 管理，`repo-update` 會自動改用 git diff 取得精確差異，無需修改本 SKILL。
- Repo 全域的 `update`（不帶 `<APP-NAME>`）不會深入各 App 子專案內部做 git diff，僅在根目錄結構層級記錄「該 App 存在／不存在」；要追蹤某個 App 內部的詳細變更，請改用 `update <APP-NAME>`（見下方〈指定 App 專屬注意事項〉）。
- 執行 `update` 前若不確定目前是否為預期的完整掃描範圍，先執行 `scan` 預覽差異再決定是否寫入，避免把不完整的掃描結果誤記錄為正式版本。
- `.runtime/repo-update/repo-update.md` 是唯一事實來源的差異歷程紀錄，請勿手動刪除既有版本條目；若需修正錯誤記錄，於新版本條目中註明「更正說明」，而非回頭竄改舊版本內容。

### 指定 App（`update <APP-NAME>`）專屬注意事項

- `update <APP-NAME>` 只影響該 App 自己的 `.runtime/repo-update/repo-update_<APP-NAME>.md` 與 `apps/<APP-NAME>/README.md`，不會動到 Repo 全域的 `.runtime/repo-update/repo-update.md`／根目錄 `README.md`；兩套版本序列各自獨立，不會互相遞增或覆蓋。
- 執行前建議先 `/repo-update scan <APP-NAME>` 預覽差異，尤其是該 App 結構較複雜（多個子模組）時，避免一次寫入涵蓋過多不相關變動的版本紀錄。
- `<APP-NAME>` 需與 `apps/` 下實際目錄名稱完全一致；若不確定正確名稱，先執行 `/repo-update scan` 或直接查看 `apps/` 目錄清單再下指令，不可憑記憶猜測拼字。
- 若該 App 本身有獨立的 git 子倉庫，差異比對會優先採該 App 範圍內的 git diff，精確度較高；若無，則退回結構快照比對，內容層級差異僅能標示「可能已更新」，處理方式與 Repo 全域一致。
- 多個 App 需要同時更新時，需逐一分別下 `update <APP-NAME>` 指令（每個 App 一次），不會有「一次更新全部 App」的批次指令，以避免把不同 App 互不相關的差異混在同一筆版本紀錄中，降低可追溯性。
- 首次針對某個 App 執行 `update <APP-NAME>` 時，若該 App 尚無 `README.md`，會先建立最小骨架再寫入內容；若使用者不希望自動建立，應在下指令前先明確告知，本 SKILL 不會主動略過建立骨架這一步。

### 指定 App（`release <APP-NAME>`）專屬注意事項

- `release <APP-NAME>` 只讀取既有的 `repo-update_<APP-NAME>.md`，不會觸發新的掃描；若該 App 自上次 `update <APP-NAME>` 後又有新變動但尚未 `update`，`release` 不會知道也不會涵蓋這些變動。
- `apps/<APP-NAME>/RELEASE-NOTES.md` 與同目錄的 `README.md` 是各自獨立的檔案，`release` 不會更動 `README.md`；`update <APP-NAME>` 也不會更動 `RELEASE-NOTES.md`。
- 若 `repo-update_<APP-NAME>.md` 中有版本因內容層級差異無法確認性質、僅標示「無法確認變化性質，僅記錄檔案有異動」，`release` 仍會原樣將該敘述帶入 Release Notes 的新版功能說明與異動明細兩段，不會自行補充推測內容。
- 「新版功能說明」段落是差異摘要的功能導向改寫，不是重新掃描程式碼或 git diff 的結果；若差異摘要本身記錄得過於簡略或偏向檔案層級描述（例如只寫檔名而非行為），新版功能說明的敘述精確度會受限於該差異摘要，此為設計上的限制，不會另行補充摘要中沒有的資訊。
- 首次針對某個 App 執行 `release <APP-NAME>` 時，若該 App 尚無 `RELEASE-NOTES.md`，會先建立最小骨架再寫入內容；若使用者不希望自動建立，應在下指令前先明確告知。
- `release <APP-NAME>` 會額外讀取（但不修改）`apps/<APP-NAME>` 下的 `package.json` 與 `pyproject.toml` 取得 `version` 欄位，附加於本次寫入的 Release Notes 標題；此版號僅是執行當下的快照，不代表該歷史版本條目發布時的實際套件版號。
- 前後端技術棧不同的 App（例如前端 Node.js + 後端 Python）常會同時存在 `frontend/package.json` 與 `backend/pyproject.toml`，兩者版號各自獨立維護，`release` 不會將兩者合併或同步成單一版號，只會依〈release <APP-NAME>〉流程 5 的規則原樣並列於標題（見〈RELEASE-NOTES.md 檔案結構〉）；若使用者希望前後端共用同一版號，需自行手動同步兩份檔案的 `version` 欄位，非本 SKILL 職責。
- 若在同一次 `update <APP-NAME>` 已寫入但尚未 `release` 的差異紀錄期間，版號來源檔案（`package.json` 或 `pyproject.toml`）的版號有變動，之後執行 `release` 只會取當下讀到的最新版號，且會套用到本次一併處理的所有待發布版本條目，不會逐版本回推對應的歷史版號。

## 溝通

- 回覆使用繁體中文。
- `scan` 與 `status` 僅回報摘要，不主動詢問是否要寫入；使用者需明確下 `update` 指令才執行寫入動作。
- 差異摘要優先以條列呈現，並依〈README.md 同步章節規則〉的分類分組，方便使用者快速掌握本次同步範圍。
- 若掃描結果與使用者預期落差很大（例如偵測不到剛新增的 App），先提示可能原因（路徑、命名、掃描範圍），不要直接假設是使用者操作錯誤。
- `release <APP-NAME>` 完成後，需清楚告知使用者本次彙整了差異紀錄的哪些版本區間、本次標示的套件版號（`package.json`／`pyproject.toml`，或找不到／找到多個的情況）、寫入 `RELEASE-NOTES.md` 的條目數量；若判定無新版本可 release，直接說明目前最新版本號，不寫入任何檔案。
