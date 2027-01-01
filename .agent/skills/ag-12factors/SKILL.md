---
name: ag-12factors
description: 依 humanlayer/12-factor-agents 方法論的 12 項原則，逐一檢查指定 Agent App 是否符合，每項原則各對應一個以原則命名的友善指令（如 own-prompts、pause-resume），並提供 help 與一次檢查全部原則的 check-all 指令；各指令皆可加上 gen-report 參數決定是否落地產出檢查報表。
version: 2.0.0
updated: 2026-08-07
triggers:
  - "ag-12factors"
  - "/ag-12factors"
  - "12-factor-agents"
  - "12 factor agents"
  - "12 個 factor"
  - "agent 12 factors"
  - "檢查 agent 是否符合 12 factor"
---

# ag-12factors：Agent App 12-Factor 原則檢查

`ag-12factors` 依 [humanlayer/12-factor-agents](https://github.com/humanlayer/12-factor-agents) 提出的 12 項打造可靠 LLM Agent 的工程原則，逐一檢查本 Repo 內指定的 Agent App（`apps/<APP-NAME>`）目前程式碼與架構是否符合。12 項原則各自對應一個以該原則命名的友善指令（例如 `own-prompts`、`pause-resume`），可單獨執行，也可用 `check-all` 一次跑完全部 12 項並產出總覽。

**SKILL 版本**：`v2.0.0`（更新日期：2026-08-07）。版本號與更新日期為本檔案 frontmatter 的 `version` / `updated` 欄位，任何修改都必須依〈版本與備份機制〉更新，不得只改內容不改版本。

> **v2.0.0 變更提醒**：本 SKILL 原名 `agent-12factors`，指令原採 `factor-01` ~ `factor-12` 編號命名；v2.0.0 起更名為 `ag-12factors`，指令改為依各原則命名的友善名稱（見下方〈指令對照表〉），屬破壞性介面變更，舊版指令不再可用。異動細節見 `CHANGELOG.md`。

每項原則的完整原文精神、詳細檢查項目與判定基準，見同目錄 `README.md`；`SKILL.md` 只定義指令、流程與報表規則。

## 指令對照表

| # | 指令 | 原則（英文） | 原則（中文） |
|---|------|--------------|--------------|
| 01 | `nl-to-tools` | Natural Language to Tool Calls | 自然語言轉工具呼叫 |
| 02 | `own-prompts` | Own Your Prompts | 掌控你的 Prompt |
| 03 | `own-context` | Own Your Context Window | 掌控你的 Context Window |
| 04 | `structured-tools` | Tools Are Just Structured Outputs | 工具只是結構化輸出 |
| 05 | `unify-state` | Unify Execution State And Business State | 統一執行狀態與商業狀態 |
| 06 | `pause-resume` | Launch/Pause/Resume With Simple APIs | 用簡單 API 啟動/暫停/恢復 |
| 07 | `contact-humans` | Contact Humans With Tool Calls | 用工具呼叫聯繫人類 |
| 08 | `own-control-flow` | Own Your Control Flow | 掌控你的控制流程 |
| 09 | `compact-errors` | Compact Errors Into Context Window | 將錯誤精簡後放入 Context |
| 10 | `small-agents` | Small, Focused Agents | 小而專注的 Agent |
| 11 | `trigger-anywhere` | Trigger From Anywhere, Meet Users Where They Are | 隨處可觸發，主動貼近使用者 |
| 12 | `stateless-reducer` | Make Your Agent A Stateless Reducer | 讓 Agent 成為無狀態 Reducer |

## 指令

```
/ag-12factors help [<指令名稱>|check-all]
/ag-12factors check-all [<APP-NAME>] [gen-report]
/ag-12factors nl-to-tools [<APP-NAME>] [gen-report]
/ag-12factors own-prompts [<APP-NAME>] [gen-report]
/ag-12factors own-context [<APP-NAME>] [gen-report]
/ag-12factors structured-tools [<APP-NAME>] [gen-report]
/ag-12factors unify-state [<APP-NAME>] [gen-report]
/ag-12factors pause-resume [<APP-NAME>] [gen-report]
/ag-12factors contact-humans [<APP-NAME>] [gen-report]
/ag-12factors own-control-flow [<APP-NAME>] [gen-report]
/ag-12factors compact-errors [<APP-NAME>] [gen-report]
/ag-12factors small-agents [<APP-NAME>] [gen-report]
/ag-12factors trigger-anywhere [<APP-NAME>] [gen-report]
/ag-12factors stateless-reducer [<APP-NAME>] [gen-report]
```

| 子指令 | 目的 | 是否寫入檔案 |
|--------|------|--------------|
| `help` | 顯示語法、〈指令對照表〉與典型流程摘要；帶特定指令名稱或 `check-all` 時顯示該指令的詳細用法 | 否 |
| 12 項原則指令（見〈指令對照表〉） | 針對單一原則檢查指定 Agent App | 僅在帶 `gen-report` 時才寫入 |
| `check-all` | 依序檢查全部 12 項原則，產出總覽 | 僅在帶 `gen-report` 時才寫入 |

`<APP-NAME>` 為選填參數，對應 `apps/<APP-NAME>`；`gen-report` 為選填旗標，可放在指令任意位置（例如 `own-context mars-agent gen-report` 或 `own-context gen-report`）。

## 共同規則

- **檢查對象判定**：
  1. 使用者明確指定 `<APP-NAME>` 時，確認 `apps/<APP-NAME>` 目錄存在；不存在則中止，列出 `apps/` 現有子目錄請使用者確認拼字，不可自行臆測或改查其他目錄。
  2. 未指定 `<APP-NAME>` 時，掃描 `apps/` 底下各子目錄，若能明確判斷唯一一個屬於「AI Agent 應用程式」（例如含 `agent_loop.py`、`agent/` 核心模組、`skills/` 動態技能目錄等 Agent 特徵），預設以該目錄為檢查對象並向使用者說明判定依據；若有多個候選或無法判斷，列出 `apps/` 現有子目錄請使用者明確指定，不得自行猜測。
- **唯讀原則**：本 SKILL 只讀取、分析、報告，**不修改**被檢查 App 的任何程式碼；發現不符合項目一律用檢查結果呈現，交由使用者決定後續是否請 `sw-developer`／`llm-developer` 等 SKILL 修正。
- **判定基準**：每項原則的判定僅依 README.md 對應章節列出的具體檢查項目為準，不得自創標準；每個檢查項目的結論只能是下列四種之一，並附具體證據（檔案路徑與行號，或明確說明「找不到對應實作」）：
  - `✅ 符合`：找到明確對應的實作證據。
  - `⚠️ 部分符合`：有部分實作但不完整，或僅在特定路徑成立。
  - `❌ 不符合`：找不到對應實作，或現有實作明確違反原則精神。
  - `➖ 不適用`：該 App 的架構或用途使此項目不構成有效判斷依據（需說明原因，不可濫用此項規避判斷）。
- **不得臆測**：不得在未實際讀取程式碼的情況下給出結論；找不到足夠證據時，如實標記為 `❌ 不符合` 或 `➖ 不適用` 並說明理由，不可假設「應該有做到」。
- **gen-report 旗標**：
  - 未帶 `gen-report`：檢查結果僅於對話中呈現，不寫入任何檔案。
  - 帶 `gen-report`：除了於對話中呈現摘要外，另將完整檢查結果依〈報告檔案結構〉寫入 `.runtime/ag-12factors/<APP-NAME>/`，**不覆蓋舊報告**，保留歷次檢查紀錄以便追溯改善趨勢。

## 時間戳

任何需要填寫時間或產生含時間的檔名時，必須先執行 PowerShell 取得真實系統時間，不得自行推估。

```powershell
Get-Date -Format "yyyy-MM-dd HH:mm"
Get-Date -Format "yyyyMMdd-HHmm"
```

使用情境：`report-<指令名稱>-<YYYYMMDD-HHmm>.md`、`report-all-<YYYYMMDD-HHmm>.md` 的檔名與內文檢查時間；本 SKILL 自身更新時的 `updated` 欄位與 `CHANGELOG.md` 時間戳。

## 目錄結構

```text
.claude/skills/ag-12factors/
  SKILL.md                 本檔案：指令、流程、報表與版本規則
  README.md                12 項原則的完整說明與詳細檢查項目
  CHANGELOG.md              版本異動歷程（新版本在最上方，只增不改）
  versions/                 每次更新前的舊版 SKILL.md／README.md 備份

.runtime/ag-12factors/<APP-NAME>/
  report-<指令名稱>-<YYYYMMDD-HHmm>.md   單一原則的檢查報告
  report-all-<YYYYMMDD-HHmm>.md           check-all 的總覽報告
```

## `help`

顯示語法與〈指令對照表〉；帶特定指令名稱（例如 `help own-context`）時額外顯示該原則的完整檢查項目（等同 README.md 對應章節摘要）；帶 `check-all` 時說明 `check-all` 的執行範圍與輸出格式。不寫入任何檔案。

## 12 項原則指令

對指定 Agent App 執行單一原則檢查，指令名稱與對應原則見〈指令對照表〉。

必要流程：

1. 依〈共同規則〉判定檢查對象 `<APP-NAME>`。
2. 讀取 README.md 中對應章節（依指令名稱對照）的原則說明與檢查項目清單。
3. 實際瀏覽 `apps/<APP-NAME>` 底下相關程式碼（依檢查項目指引搜尋對應模式，例如 agent 主迴圈、prompt 定義檔、context 組裝邏輯、工具/function calling 定義、狀態儲存、pause/resume 介面、人機協作介面、錯誤處理、觸發入口等），不得只憑檔名或目錄結構猜測內容。
4. 逐項給出 `✅/⚠️/❌/➖` 判定與具體證據。
5. 給出該原則的整體結論（`✅ 符合` / `⚠️ 部分符合` / `❌ 不符合` / `➖ 不適用`，取決於各檢查項目結果的整體樣態，不是簡單多數決，需說明判斷理由），並列出至少一項具體可執行的改善建議（若整體已符合，可註明「無須改善」）。
6. 若帶 `gen-report`：依〈報告檔案結構〉寫入 `.runtime/ag-12factors/<APP-NAME>/report-<指令名稱>-<YYYYMMDD-HHmm>.md`。

## `check-all`

依序執行全部 12 項原則檢查，產出總覽。

必要流程：

1. 依〈共同規則〉判定檢查對象 `<APP-NAME>`（僅判定一次，12 項共用同一個檢查對象與同一次程式碼快照）。
2. 依〈指令對照表〉順序（01 ~ 12）依序執行各指令的檢查流程（步驟 2–5，不含各自的 `gen-report` 寫入）。
3. 彙整 12 項結論成總覽表（編號、指令名稱、原則名稱、整體結論、一句話理由）。
4. 於對話中先給總覽表，再視需要展開個別原則細節。
5. 若帶 `gen-report`：依〈報告檔案結構〉寫入 `.runtime/ag-12factors/<APP-NAME>/report-all-<YYYYMMDD-HHmm>.md`，內容需包含總覽表與 12 項各自的完整檢查結果（等同 12 份單項報告的合併版）。

## 報告檔案結構

存放路徑：`.runtime/ag-12factors/<APP-NAME>/`（`ag-12factors` 為本 SKILL 名稱，固定不變）。

### `report-<指令名稱>-<YYYYMMDD-HHmm>.md`

```markdown
# Agent 12-Factor 檢查報告：<APP-NAME>

- 檢查原則：<指令名稱>（Factor <NN> — <英文原則名稱> / <中文原則名稱>）
- 檢查時間：<YYYY-MM-DD HH:mm>
- SKILL 版本：ag-12factors v<version>
- 整體結論：<✅/⚠️/❌/➖> <結論摘要>

## 檢查項目

| 項目 | 結果 | 證據 | 說明 |
|------|------|------|------|
| ... | ✅/⚠️/❌/➖ | 檔案路徑:行號 或「找不到對應實作」 | 一句話說明 |

## 改善建議

- ...（若無須改善，寫「無須改善」）
```

### `report-all-<YYYYMMDD-HHmm>.md`

```markdown
# Agent 12-Factor 總覽檢查報告：<APP-NAME>

- 檢查時間：<YYYY-MM-DD HH:mm>
- SKILL 版本：ag-12factors v<version>

## 總覽

| # | 指令 | 原則 | 結論 | 理由摘要 |
|---|------|------|------|----------|
| 01 | nl-to-tools | Natural Language to Tool Calls | ✅/⚠️/❌/➖ | ... |
| 02 | own-prompts | Own Your Prompts | ✅/⚠️/❌/➖ | ... |
| ... | ... | ... | ... | ... |
| 12 | stateless-reducer | Make Your Agent A Stateless Reducer | ✅/⚠️/❌/➖ | ... |

## nl-to-tools — Natural Language to Tool Calls
（內容同單項報告的〈檢查項目〉與〈改善建議〉）

...（其餘 11 項依〈指令對照表〉順序依序展開）
```

## 版本與備份機制

本 SKILL 的版本資訊固定記錄於 `SKILL.md` frontmatter 的 `version`（語意化版本 MAJOR.MINOR.PATCH）與 `updated`（`YYYY-MM-DD`）欄位，是版本的唯一事實來源。**任何修改 `SKILL.md` 或 `README.md` 內容之前**，必須依下列順序處理，不可只改內容而略過備份與版本更新：

1. 取得目前系統時間（PowerShell，見〈時間戳〉）。
2. 將修改前的完整 `SKILL.md`、`README.md`（僅備份實際有變動的檔案）複製到 `versions/` 子目錄，檔名格式：
   - `versions/SKILL-v<舊版本號>-<YYYYMMDD>.md`
   - `versions/README-v<舊版本號>-<YYYYMMDD>.md`
   - 已存在同名備份檔時，於檔名加上 `-<HHmm>` 區分，不得覆蓋既有備份。
3. 修改正式檔案內容。
4. 依變更幅度遞增版本號：
   - **PATCH**（如 `2.0.0` → `2.0.1`）：措辭修正、錯字、報告格式微調，不影響指令行為。
   - **MINOR**（如 `2.0.0` → `2.1.0`）：新增或調整檢查項目、新增指令參數、擴充判定基準，但既有指令介面與目錄結構相容。
   - **MAJOR**（如 `2.x.x` → `3.0.0`）：SKILL 名稱、指令介面（含指令名稱本身）、報告檔案結構或目錄結構的重大變更，可能破壞既有使用方式（v1.0.0 → v2.0.0 即屬此類：SKILL 更名 `agent-12factors` → `ag-12factors`，指令由 `factor-01`~`factor-12` 改為原則友善命名）。
5. 更新 `SKILL.md` frontmatter 的 `version` 與 `updated`。
6. 於 `CHANGELOG.md` 頂部新增一筆版本紀錄（格式見該檔案），既有歷史紀錄不得刪除或覆寫。
7. 依〈與其他 SKILL 目錄的同步〉，將更新後的 `SKILL.md`、`README.md`、`CHANGELOG.md`、`versions/` 同步複製到其餘四個 Agent 的 skills 目錄，保持五份內容完全一致。若本次更新包含 SKILL 名稱變更（改資料夾名稱），五個目錄下的舊資料夾須一併改名，不得同時保留新舊兩份資料夾。

## 與其他 SKILL 目錄的同步

新增或修改本 SKILL（包含本次更新）後，皆須將整個 `ag-12factors/` 目錄（`SKILL.md`、`README.md`、`CHANGELOG.md`、`versions/`）同步複製到以下五個目錄，維持內容完全一致（依 `AGENTS.md`〈SKILL 的更新〉規則，五個目錄皆須同步，不只使用者當次提及的目錄）：

```
.agent/skills/ag-12factors/
.claude/skills/ag-12factors/
.cline/skills/ag-12factors/
.codex/skills/ag-12factors/
.xyber/skills/ag-12factors/
```

## 與其他 SKILL 的銜接

- 本 SKILL 只負責「檢查與報告」，不修改被檢查 App 的程式碼；發現的落差若需要動手修正，建議使用者另行呼叫 `sw-developer`（一般後端/前端邏輯）或 `llm-developer`（LLM/Agent 執行邏輯，例如 prompt、context、工具呼叫、control flow 相關的落差）處理，本 SKILL 不主動觸發修正流程。
- 與 `code-reviewer` 的分工：`code-reviewer` 從程式碼品質、正確性、規範一致性角度審查 `dev-pilot` 計畫產出；`ag-12factors` 是特定於 LLM Agent 架構設計原則的專項檢查，兩者可各自獨立使用，也可以先用 `ag-12factors` 找出架構層級落差、再用 `dev-pilot modify` 規劃修正步驟。

## 溝通

- 回覆使用繁體中文。
- 檢查結果一律先給整體結論（`✅/⚠️/❌/➖`），再展開逐項證據，避免使用者要從細節自行歸納結論。
- 找不到足夠證據判斷時，明確說明「未找到對應實作」或「證據不足」，不可含糊帶過或臆測「應該有」。
- `check-all` 完成後，先給 12 項總覽表，讓使用者快速掌握整體符合度，再詢問是否需要展開特定原則的細節或產出報告。
