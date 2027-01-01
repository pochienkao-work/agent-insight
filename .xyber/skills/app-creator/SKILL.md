---
name: app-creator
description: 建立新 App 的助手，依 App 的目標與技術棧，在 apps/ 底下建立 App 目錄，並產出該 App 專屬的 AGENTS.md（產品脈絡）、CLAUDE.md（內容為 @AGENTS.md）與 README.md；同步更新根目錄 AGENTS.md 的〈產品索引〉與〈Repository Structure〉。支援 new（建立）、check（檢查既有 App 文件是否齊全）、update（目標或技術棧異動時更新文件）。只建立說明文件與必要的忽略規則，不實作功能程式碼。
version: 1.0.0
updated: 2026-12-02
triggers:
  - "app-creator"
  - "/app-creator"
  - "建立 app"
  - "新增 app"
  - "建立新產品"
---

# app-creator：App 建立助手

`app-creator` 依 App 的**目標**與**技術棧**，在 `apps/<APP-NAME>/` 建立 App 目錄與說明文件（`AGENTS.md`、`CLAUDE.md`、`README.md`），並把新 App 登錄到根目錄 `AGENTS.md`。本 SKILL **只建立文件骨架，不實作功能程式碼**；實作請於需求與架構文件經使用者確認後，改用 `dev-pilot`。

**SKILL 版本**：`v1.0.0`（更新日期：2026-12-02）。版本號與更新日期為本檔案 frontmatter 的 `version` / `updated` 欄位，任何修改都必須依〈版本與備份機制〉更新。

## 指令

```
/app-creator help [new|check|update]
/app-creator new <APP-NAME> --goal "<目標>" --stack "<技術棧>" [--type <類型>] [--dir <子目錄>] [--data] [--dry-run]
/app-creator check <APP-NAME>
/app-creator update <APP-NAME> [--goal "<新目標>"] [--stack "<新技術棧>"] [--dry-run]
```

| 子指令 | 目的 |
|--------|------|
| `help` | 顯示語法、參數與典型流程摘要 |
| `new` | 建立 `apps/<APP-NAME>/` 與 `AGENTS.md`、`CLAUDE.md`、`README.md`，並更新根目錄 `AGENTS.md` |
| `check` | 唯讀檢查既有 App 文件是否齊全、是否與根目錄索引一致，輸出差異清單，不修改檔案 |
| `update` | 目標或技術棧異動後，更新該 App 的 `AGENTS.md`、`README.md` 與根目錄索引 |

### 參數說明

| 參數 | 必填 | 說明 | 預設／規則 |
|------|------|------|-----------|
| `<APP-NAME>` | 是 | App 目錄名稱 | 小寫英數與連字號（kebab-case），不得含空白、底線、中文；不得與 `apps/` 既有目錄同名 |
| `--goal` | 是 | App 的目標：要解決什麼問題、給誰用、核心價值 | 缺少時向使用者詢問，不得臆測 |
| `--stack` | 是 | 技術棧：語言、框架、資料庫、部署方式等 | 缺少時向使用者詢問；可寫「待確認」，但須列入〈待確認事項〉 |
| `--type` | 否 | App 類型：`web`、`api`、`web+api`、`desktop`、`cli`、`worker`、`library` | 依 `--stack` 推斷並於預覽中說明 |
| `--dir` | 否 | 子模組目錄（可重複），如 `api`、`web` | `web+api` 預設 `api`、`web`；其餘預設不分子模組 |
| `--data` | 否 | 需要開發環境執行期資料目錄 `data/<APP-NAME>-data/` | 預設不建立；使用時須先更新 `.gitignore` |
| `--dry-run` | 否 | 只預覽將建立／修改的檔案與內容摘要，不寫入 | `new` 與 `update` 皆可使用 |

互動規則：必填參數不足時，先以一次提問補齊（目標、技術棧、使用者、是否處理個資），不得逐項反覆追問，也不得自行假設。

## 共同規則

- 一律先讀根目錄 `AGENTS.md`，所建立文件不得與其衝突；衝突時停下並回報。
- 未經使用者明確指示，不得擅自修改 `docs/compliance/` 內的既有官方規範原文。
- 寫入前先檢查目標路徑：`apps/<APP-NAME>/` 已存在時**不得覆寫**，改建議 `update` 或請使用者改名。
- `new` 與 `update` 在實際寫入前，必須先展示預覽（檔案清單、各檔摘要、根目錄 `AGENTS.md` 將變更的列），**取得使用者確認後才寫入**；`--dry-run` 則在預覽後結束。
- 寫入含反斜線或跳脫序列的檔案，使用 Write／Edit 工具，不用殼層 heredoc。
- 所有文件使用繁體中文與台灣術語；技術名詞與識別字保留原文。
- 不得臆測：目標、技術棧、使用者、法規適用性不明者，標示「待確認」並列入 AGENTS.md〈待確認事項〉。
- 不得將真實資料放入任何文件，範例一律為合成資料。
- 區分「已實作」「模擬驗證」「規劃中」；剛建立的 App 現況一律為「規劃中（僅文件）」。
- 兩個 App 的程式不得互相引用；`AGENTS.md` 需註明此限制。
- 時間戳：需要日期時先以 PowerShell 取得真實系統時間（`Get-Date -Format "yyyy-MM-dd"`），不得自行推估。

## `new`（建立 App）

### 流程

1. **讀取脈絡**：讀根目錄 `AGENTS.md`（含〈產品索引〉、〈Repository Structure〉、〈開發與正式環境的儲存規範〉）；列出 `apps/` 既有目錄，確認名稱未衝突；若有既有 App，讀其 `AGENTS.md` 作為格式與用語參考。
2. **補齊參數**：驗證 `<APP-NAME>` 格式；`--goal`／`--stack` 不足時一次詢問。同時確認：主要使用者、是否處理健康資料或個資、是否已有需求／架構文件（`docs/plan/`、`docs/design/`）。
3. **推導內容**：依目標與技術棧決定類型、子模組、必要治理章節（見〈內容規則〉），技術棧中每一項標註用途；不確定處標「待確認」。
4. **預覽並確認**：展示將建立的目錄樹、三份文件的章節與重點、根目錄 `AGENTS.md` 的變更內容；等待使用者確認。
5. **建立檔案**（依序）：
   1. `apps/<APP-NAME>/` 與各子模組目錄（空目錄以 `.gitkeep` 保留）。
   2. `apps/<APP-NAME>/AGENTS.md`（見〈AGENTS.md 範本〉）。
   3. `apps/<APP-NAME>/CLAUDE.md`，內容僅一行 `@AGENTS.md`。
   4. `apps/<APP-NAME>/README.md`（見〈README.md 範本〉）。
   5. 各子模組若為獨立可執行單位，建立精簡的 `README.md`（用途、技術、啟動方式「待實作」）；子模組不另建 `AGENTS.md`，除非使用者要求。
   6. 帶 `--data` 時：先更新根目錄 `.gitignore`（忽略 `data/<APP-NAME>-data/` 的資料內容，但保留 compose 與設定檔進版控；確認不誤排除 `docs/compliance/` 內的 `.xlsx`／`.csv`），再建立 `data/<APP-NAME>-data/` 與 `.gitkeep`。
6. **更新根目錄 `AGENTS.md`**：
   - 〈產品索引〉表新增一列：產品、目錄、現況（規劃中）、產品脈絡（連結其 `AGENTS.md`）、需求／架構（無則填「待建立」）。
   - 〈Repository Structure〉的 `/apps` 區塊補上新 App；若原文寫「目前為空，尚未建立」，改為實際現況。
   - 更新前先備份或確認可比對差異；只改上述兩處，不動其他內容；仍須維持 32 KiB 以下。
7. **驗證**：讀回建立的檔案，確認 `CLAUDE.md` 內容、連結路徑有效、根目錄索引與目錄一致；回報時列出實際建立／修改的檔案與驗證結果，未驗證項目明說。
8. **提示後續**：建議下一步為 `req-analyst`（需求）→ `sw-expert`（架構）→ `dev-pilot plan`（實作），不自動啟動。

### 內容規則

依 App 特性挑選，不要把與該 App 無關的章節硬塞進去：

| 條件 | 必含內容 |
|------|----------|
| 處理健康資料或個資 | 資料分區、去識別化、稽核、合成資料限制，連結根目錄 `AGENTS.md` 對應章節；欄位語意依 TW Core IG |
| 含機器學習 | 連結根目錄〈機器學習共通要求〉、〈AI 風險管理〉，並標明風險分級預設為「高」 |
| 含前端 | 前端啟動一律用 `./node_modules/.bin/<工具>`，不用 `npx`；埠號由 `.env` 設定 |
| 含資料庫 | PostgreSQL 17、埠號由 `.env` 設定不得寫死、遷移（migration）套用規則 |
| 含 LLM／Agent | 標示根目錄「Agent、MCP、RAG 章節目前不適用」，須先完成架構文件與風險審查 |
| 需要資料目錄 | 依〈開發與正式環境的儲存規範〉，Dev 在 `data/<APP-NAME>-data/`，Production 設定放 `apps/<APP-NAME>/deployment/` |

## AGENTS.md 範本

`apps/<APP-NAME>/AGENTS.md` 章節如下（依內容規則增減，章節標題固定以利跨 App 一致）：

```markdown
# AGENTS.md（<APP-NAME>）

本檔補充根目錄 [AGENTS.md](../../AGENTS.md)，不取代；兩者衝突時停下並回報。
**Output Language Requirement**：與根目錄相同，一律使用繁體中文。

## 產品概述
- 名稱、一句話定位
- 目標：<--goal 內容，展開為 2–4 點>
- 主要使用者與使用情境
- 範圍：做什麼／**不做什麼**

## 現況
| 項目 | 狀態 |
|------|------|
| 整體 | 規劃中（僅文件，尚無程式碼） |
| 需求文件 | 待建立 |
| 架構文件 | 待建立 |

（狀態僅用「已實作」「模擬驗證」「規劃中」）

## 技術棧
| 層級 | 技術 | 用途 | 狀態（已定案／待確認） |
|------|------|------|------------------------|

## 目錄結構
<apps/<APP-NAME>/ 目錄樹與各目錄用途>

## 開發階段（垂直切片）
| 階段 | 內容 | 完成判準（可在 Web／CLI 上實際驗收） | 狀態 |
|------|------|--------------------------------------|------|

（階段順序以使用者確認為準，初版標「草案」）

## 本 App 的特別規範
<依內容規則加入：資料治理、ML、前端、資料庫、儲存位置等，連結根目錄章節而非複製>

## 已知偏離
本 App 與根目錄 AGENTS.md 不一致之處，註明適用條件與重新檢討時機；無則寫「無」。

## 待確認事項
- [ ] <每一項「待確認」的事項、影響範圍、需由誰決定>
```

## README.md 範本

`apps/<APP-NAME>/README.md` 面向開發者與維運者，章節：

```markdown
# <APP-NAME>

> <一句話定位>　現況：規劃中（僅文件）

## 目標
<--goal 內容>

## 技術棧
| 層級 | 技術 | 說明 |
|------|------|------|

## 目錄結構
<目錄樹>

## 快速開始
尚未實作。實作完成後補上：前置需求、環境變數（`.env.example`）、安裝、啟動、測試指令。
（埠號與密碼由 `.env` 設定，不寫死、不提交。）

## 文件
- [AGENTS.md](AGENTS.md)：AI Agent 工作脈絡與本 App 規範
- 需求／架構：待建立（置於 `docs/` 對應目錄）
- 根目錄規範：[../../AGENTS.md](../../AGENTS.md)

## 開發規範摘要
<連結根目錄，列出本 App 最相關的 3–5 條>

## 修訂紀錄
| 日期 | 版本 | 摘要 |
|------|------|------|
| <YYYY-MM-DD> | 0.0.1 | 建立 App 骨架與說明文件 |
```

README 的目標與技術棧**必須與 AGENTS.md 一致**；兩份文件不一致時以 AGENTS.md 為準並修正 README。

## `check`（唯讀）

1. 確認 `apps/<APP-NAME>/` 存在，且含 `AGENTS.md`、`CLAUDE.md`（內容為 `@AGENTS.md`）、`README.md`。
2. 比對 `AGENTS.md` 與 `README.md` 的目標、技術棧、目錄結構是否一致；比對實際目錄與文件記載是否一致。
3. 確認根目錄 `AGENTS.md` 〈產品索引〉含該 App，且現況、連結正確；〈待確認事項〉是否仍有已過時項目。
4. 輸出差異清單（缺漏、不一致、過時）與建議指令；**不修改任何檔案**。

## `update`（更新文件）

1. 讀取現有 `AGENTS.md`、`README.md`，不存在時改建議 `new`。
2. 依 `--goal`／`--stack` 或使用者描述，整理「修改前 → 修改後」摘要，並先展示預覽；確認後才寫入。
3. 同步更新 `AGENTS.md`、`README.md`、根目錄〈產品索引〉；保留〈修訂紀錄〉並新增一筆，不覆寫既有歷史。
4. 技術棧變動導致已實作程式不符時，標示為「待調整」列入〈待確認事項〉，不自行改程式。

## 與其他 SKILL 的銜接

| 後續需求 | 使用 SKILL |
|----------|-----------|
| 目標模糊、想先發想 | `brainstorm` → `req-analyst` |
| 需求規格 | `req-analyst` |
| 架構與技術選型 | `sw-expert`、`medical-sw-expert`、`cloud-expert` |
| 實作 | `dev-pilot`（plan／execute） |
| 既有 App 複製改名 | `app-fork` |
| 現況同步與 Release Notes | `repo-update` |

## 版本與備份機制

版本記錄於 `SKILL.md` frontmatter 的 `version`（MAJOR.MINOR.PATCH）與 `updated`，為版本唯一事實來源。**任何修改 `SKILL.md` 或 `README.md` 之前**：

1. 以 PowerShell 取得系統時間。
2. 將修改前的 `SKILL.md`、`README.md`（僅有變動者）複製到 `versions/`，檔名 `SKILL-v<舊版本>-<YYYYMMDD>.md`、`README-v<舊版本>-<YYYYMMDD>.md`；同名已存在時加 `-<HHmm>`，不得覆蓋。
3. 修改內容。
4. 遞增版本：PATCH＝措辭修正；MINOR＝新增或調整流程、參數，介面相容；MAJOR＝SKILL 名稱、指令介面或產出目錄結構的重大變更。
5. 更新 frontmatter 與標題下方〈SKILL 版本〉提示行。
6. 於 `CHANGELOG.md` 頂部新增紀錄，不得刪改歷史。
7. 依下節同步到四個 Agent 目錄。

## 與其他 SKILL 目錄的同步

新增或修改本 SKILL 後，須將整個 `app-creator/` 目錄（`SKILL.md`、`README.md`、`CHANGELOG.md`、`versions/`）同步到下列四處並保持內容完全一致（依 `AGENTS.md`〈SKILL的更新〉）：

```
.agent/skills/app-creator/
.claude/skills/app-creator/
.codex/skills/app-creator/
.xyber/skills/app-creator/
```

## 溝通

- 回覆使用繁體中文。
- 先給高信號摘要（將建立什麼、有哪些待確認），再列細節。
- 寫入前必須預覽並取得確認；完成後列出實際異動檔案與驗證結果，未執行的驗證明說。
