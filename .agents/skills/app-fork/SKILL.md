---
name: app-fork
description: App 分割複製與改名助手，處理 apps/ 底下某個 App 需要「複製出一份獨立新版本並積極更改命名」的過渡情境（例如 xyberday-desktop → smeltiq-desktop 這類命名異動中）；複製動作以該 App 的 .gitignore 為基準（透過 git 原生引擎比對，不自行解析 gitignore 語法），不會把不該上 git 的檔案複製到新 App；改名動作則另以獨立指令執行，逐項確認後才寫入。
version: 1.0.0
updated: 2026-09-18
triggers:
  - "app-fork"
  - "/app-fork"
  - "複製 app"
  - "分割 app"
  - "app 改名"
  - "fork app"
  - "app 命名異動"
  - "新版 app"
---

# app-fork：App 分割複製與改名助手

`app-fork` 扮演負責處理「`apps/` 底下某個 App 需要複製出一份獨立新版本，並積極更改命名」這類過渡情境的角色（典型案例見 `AGENTS.md` 中 `xyberday-desktop` → `smeltiq-desktop`、`xyberday-web` 分裂為 `smeltiq-web`／官網轉型的「命名異動中」敘述）。本 SKILL 明確拆成兩個獨立動作：

1. **`copy`**：把既有 App 目錄底層複製為一份新目錄（新名稱），複製範圍以該 App 的 `.gitignore` 為基準，不複製「不該上 git」的檔案（如 `node_modules/`、`.venv/`、`dist/`、`.env` 等）。純粹的位元組複製，不做任何文字內容判斷或改寫。
2. **`rename`**：在已存在的 App 目錄內，把品牌／名稱字串從舊名改為新名，這是需要語意判斷的動作，逐項列出候選異動供使用者確認後才寫入。

兩個動作故意分離：`copy` 是機械、低風險、可重複執行的操作；`rename` 是需要判斷、有風險（可能誤改不相關字串）的操作。不會有「一鍵複製並自動改名」的單一指令，避免在同一步驟中混入不同風險等級的操作。

**SKILL 版本**：`v1.0.0`（建立日期：2026-09-18）。版本號與更新日期為本檔案 frontmatter 的 `version` / `updated` 欄位，任何修改都必須依〈版本與備份機制〉更新，不得只改內容不改版本。

## 指令

```
/app-fork help [copy|rename|status]
/app-fork copy <OLD-APP-NAME> <NEW-APP-NAME> [--keep-git]
/app-fork rename <APP-NAME> <OLD-BRAND> <NEW-BRAND>
/app-fork status <APP-NAME>
```

| 子指令 | 目的 | 是否寫入檔案 |
|--------|------|--------------|
| `help` | 顯示語法、參數與典型流程摘要 | 否 |
| `copy <OLD-APP-NAME> <NEW-APP-NAME> [--keep-git]` | 將 `apps/<OLD-APP-NAME>` 依 `.gitignore` 基準複製為 `apps/<NEW-APP-NAME>`，並寫入分割紀錄 | 是 |
| `rename <APP-NAME> <OLD-BRAND> <NEW-BRAND>` | 在 `apps/<APP-NAME>` 內，將品牌／名稱字串由 `<OLD-BRAND>` 改為 `<NEW-BRAND>`，逐項確認後寫入，並追加改名紀錄 | 是 |
| `status <APP-NAME>` | 顯示該 App 的分割／改名歷程紀錄 | 否 |

使用者只說「幫我把 xxx 複製成 yyy」「xxx 要分割出一個新版本叫 yyy」，視同 `copy xxx yyy`；若使用者說「把 xxx 裡面的 OldBrand 改成 NewBrand」，視同 `rename xxx OldBrand NewBrand`。`copy` 與 `rename` 不會被自動串接執行——即使使用者的敘述聽起來像一次要做完兩件事，仍須先完成 `copy` 並讓使用者確認新目錄無誤，再另下 `rename` 指令，不可在同一輪自動接續執行 `rename`。

## 共同規則

- `<OLD-APP-NAME>`／`<APP-NAME>` 必須對應 `apps/` 底下實際存在的子目錄；找不到時列出 `apps/` 現有子目錄供使用者確認拼字，不可自行臆測。
- `<NEW-APP-NAME>` 若已存在於 `apps/` 底下，`copy` 必須中止並詢問使用者是否要改用其他新名稱，不可覆蓋既有目錄。
- 所有分割與改名紀錄集中存放於 `.runtime/app-fork/<APP-NAME>.md`（`<APP-NAME>` 為**新 App** 的目錄名稱），採「只增不改」原則，歷史紀錄不得刪除或覆寫。
- 每次 `copy`／`rename` 前後皆以 PowerShell 取得真實系統時間，不得自行推估（見〈時間戳〉）。
- 不得憑空臆測何者為「品牌字串」——`rename` 一律只處理使用者明確指定的 `<OLD-BRAND>` 字串，不主動擴大比對範圍（例如不會自行猜測同義詞或縮寫也要一併改）。

## 時間戳

任何需要填寫時間或產生含時間的紀錄時，必須先執行 PowerShell 取得真實系統時間，不得自行推估。

```powershell
Get-Date -Format "yyyy-MM-dd HH:mm"
```

## `copy <OLD-APP-NAME> <NEW-APP-NAME> [--keep-git]`

複製範圍以「.gitignore 應排除的檔案不複製」為原則，具體流程：

1. 確認 `apps/<OLD-APP-NAME>` 存在，且 `apps/<NEW-APP-NAME>` 不存在（存在則中止，見〈共同規則〉）。
2. 判斷 `apps/<OLD-APP-NAME>` 是否已有自己的 `.git`：
   - **是**：直接在該目錄下執行 `git ls-files` 與 `git ls-files --others --exclude-standard`，兩者聯集即為「應複製的完整檔案清單」（tracked 檔案 ＋ 未追蹤但未被忽略的檔案）。不修改該目錄既有的 `.git`。
   - **否**：在該目錄下暫時執行 `git init -q`（不 `git add`、不 `git commit`，僅借用 git 原生引擎讀取 `.gitignore` 語意），再執行 `git ls-files --others --exclude-standard` 取得「未被忽略的完整檔案清單」。此步驟只借用 git 當比對工具，不代表把該 App 正式納入版本控管。
3. 依上一步取得的檔案清單，將對應檔案（保留相對路徑結構）複製到新建立的 `apps/<NEW-APP-NAME>` 目錄。
4. 若步驟 2 為「否」（複製前該目錄原本沒有 `.git`）：
   - 未帶 `--keep-git`（預設）：複製完成後，移除 `apps/<OLD-APP-NAME>` 下**暫時建立**的 `.git`（`Remove-Item -Recurse -Force .git`），讓來源目錄維持「未上 git」的原狀；新建立的 `apps/<NEW-APP-NAME>` 本身也不含 `.git`。
   - 帶 `--keep-git`：保留 `apps/<OLD-APP-NAME>` 下暫時建立的 `.git`（不清除），讓來源目錄之後可以直接用「情況：是」的路徑重複執行 `copy`（例如需要多次 refork），但等同讓該 App 從此變成有 git 版本控管，須明確告知使用者這個副作用。
   - 若步驟 2 為「是」（原本就有 `.git`），`--keep-git` 參數無意義，忽略並提示使用者。
5. 取得目前系統時間（PowerShell），將本次分割紀錄以新版本條目追加寫入 `.runtime/app-fork/<NEW-APP-NAME>.md`（格式見〈app-fork 紀錄檔結構〉），內容包含：來源 App、複製檔案數、是否有無法識別的複雜 `.gitignore` 規則、`--keep-git` 是否套用。
6. 回報使用者：新目錄路徑、複製的檔案數量、來源目錄的 `.git` 處理結果（清除／保留／原本就有）、提醒尚未執行 `rename`——新 App 目前內容與舊 App 完全相同，品牌字串尚未更新。

**限制與提醒**：
- 步驟 2「否」的情況下，若該 App 目錄內有巢狀 `.gitignore`（子目錄各自有自己的 `.gitignore`），`git ls-files --others --exclude-standard` 仍能正確處理，因為這是 git 原生行為，不是本 SKILL 自行解析的結果。
- 若該 App 目錄完全沒有 `.gitignore`，`copy` 會複製全部檔案（含 `node_modules/` 等大型目錄），執行前應提示使用者確認，避免非預期地複製大量無用檔案。

## `rename <APP-NAME> <OLD-BRAND> <NEW-BRAND>`

在既有 App 目錄內進行品牌／名稱字串取代，流程強調「先列出候選異動、經確認才寫入」：

1. 確認 `apps/<APP-NAME>` 存在。
2. 在 `apps/<APP-NAME>` 目錄下（依〈copy〉步驟 2 同樣的方式取得「應處理的檔案清單」，排除 `.gitignore` 忽略的檔案，理由相同：不去搜尋 `node_modules/` 等不相關內容），搜尋所有出現 `<OLD-BRAND>` 字串的檔案與行號。
3. 將搜尋結果分類列出給使用者確認，至少分為：
   - 設定檔／中繼資料（如 `package.json`／`pyproject.toml` 的 `name` 欄位、視窗標題設定）
   - 原始碼／UI 文字（程式邏輯中出現的字串，可能影響顯示或內部識別，需特別提醒）
   - 文件（`README.md`、其他 `.md` 檔案）
4. 使用者確認要套用的範圍後（可能選擇「全部套用」或「排除某幾筆」），才實際執行文字取代；**不得未經確認直接全面取代**。
5. 取得目前系統時間（PowerShell），將本次改名紀錄追加寫入 `.runtime/app-fork/<APP-NAME>.md`（格式見〈app-fork 紀錄檔結構〉），內容包含：`<OLD-BRAND>` → `<NEW-BRAND>`、實際套用的檔案清單與筆數、使用者排除的項目（若有）。
6. 回報使用者：本次實際修改的檔案數量與清單、提醒 `AGENTS.md` 等 Repo 層級文件的對應說明（若有提及該 App 舊名稱）不屬於本指令自動處理範圍，需使用者另行確認是否要同步更新。

**限制與提醒**：
- 本指令不處理跨檔案的「檔名」或「資料夾名」本身是否要改名（例如目錄內某檔案叫 `xyberday-logo.png`），僅處理檔案**內容**中的字串；若需要連檔名也一併改，使用者需明確額外指出，本 SKILL 不主動臆測。
- 不會修改 `AGENTS.md`——該檔案是 Repo 層級的命名對照說明文件，涉及多個 App 之間的關係敘述，需要人工判斷語意是否要更新，不適合由字串取代自動處理。

## app-fork 紀錄檔結構

存放路徑：`.runtime/app-fork/<APP-NAME>.md`（`<APP-NAME>` 為該筆紀錄所屬的 App 目錄名稱；`copy` 寫入**新** App 的紀錄檔，`rename` 寫入**被改名** App 的紀錄檔，兩者可能是同一個檔案）。

```markdown
# App Fork/Rename Log: smeltiq-desktop

紀錄 apps/smeltiq-desktop 的分割複製與改名歷程。

## 歷程（新紀錄在最上方）

### rename — 2026-09-18 15:40
**異動**：XyberdayDesktop → SmeltiqDesktop
**套用檔案**：12 筆（package.json、README.md、src/main.ts 等，詳見下方清單）
**使用者排除項目**：無

### copy — 2026-09-18 10:51
**來源**：apps/xyberday-desktop
**複製檔案數**：1,204
**來源目錄 .git 處理**：暫時建立後已清除（未帶 --keep-git）
**無法識別的 .gitignore 規則**：無
```

## 版本與備份機制

本 SKILL 的版本資訊固定記錄於 `SKILL.md` frontmatter 的 `version`（語意化版本 MAJOR.MINOR.PATCH）與 `updated`（`YYYY-MM-DD`）欄位，是版本的唯一事實來源。**任何修改 `SKILL.md` 內容之前**，必須依下列順序處理，不可只改內容而略過備份與版本更新：

1. 取得目前系統時間（PowerShell，見〈時間戳〉）。
2. 將修改前的完整 `SKILL.md` 複製到同目錄 `versions/` 子目錄，檔名格式：`versions/SKILL-v<舊版本號>-<YYYYMMDD>.md`；已存在同名備份檔時，於檔名加上 `-<HHmm>` 區分，不得覆蓋既有備份。
3. 修改正式 `SKILL.md` 內容。
4. 依變更幅度遞增版本號：
   - **PATCH**：措辭修正、錯字、格式微調，不影響指令行為或既有檔案格式。
   - **MINOR**：新增或調整規則細節，但既有指令介面（`copy`／`rename`／`status`）與檔案存放路徑相容。
   - **MAJOR**：SKILL 名稱、指令介面或紀錄檔結構的重大變更，可能破壞既有使用方式或既有已產生的檔案格式。
5. 更新 `SKILL.md` frontmatter 的 `version` 與 `updated`，並同步更新本檔案標題下方的〈SKILL 版本〉提示行。
6. 於同目錄 `CHANGELOG.md` 頂部新增一筆版本紀錄，既有歷史紀錄不得刪除或覆寫。
7. 依〈與其他 SKILL 目錄的同步〉，將更新後的 `SKILL.md`、`CHANGELOG.md`、`versions/` 同步複製到其餘四個 Agent 的 skills 目錄，保持五份內容完全一致。

## 與其他 SKILL 目錄的同步

新增或修改任何 SKILL（包含 `app-fork` 自身）後，皆須將該 SKILL 目錄下的檔案同步複製到以下五個目錄，維持內容完全一致：

```
.agent/skills/app-fork/
.claude/skills/app-fork/
.cline/skills/app-fork/
.codex/skills/app-fork/
.xyber/skills/app-fork/
```

`app-fork` 與 `repo-update` 的銜接：`copy` 完成後產生的新 App（`apps/<NEW-APP-NAME>`）尚無任何 `repo-update` 快照紀錄，建議使用者接著執行 `/repo-update update <NEW-APP-NAME>` 建立該新 App 的初始快照，作為之後追蹤現況差異的比對基準；`app-fork` 本身不會自動呼叫 `repo-update`，需使用者另行下指令。

## 溝通

- 回覆使用繁體中文。
- `copy` 執行前若偵測到目標 App 沒有 `.gitignore`，需明確提示「將複製全部檔案，可能包含大型相依目錄」，並等使用者確認才繼續。
- `rename` 一律先列出候選異動清單供確認，不得在使用者尚未確認前寫入任何檔案。
- `status` 僅回報摘要，不主動詢問是否要執行 `copy`／`rename`。
- 若複製或改名過程中遇到本 SKILL 明確定義為「限制」的情況（如巢狀 `.gitignore` 特殊規則、`AGENTS.md` 未同步更新），需主動提示，不得略過不提。
