# ag-12factors 版本異動歷程

紀錄 `ag-12factors` SKILL 每次更新的版本號、日期與異動內容。**只增不改**：新版本紀錄一律加在最上方，既有歷史紀錄不得刪除或覆寫。每次更新前的舊版 `SKILL.md`／`README.md` 備份存放於同目錄 `versions/` 子目錄，詳見 `SKILL.md`〈版本與備份機制〉。

## v2.0.0 — 2026-08-07 10:27

- **SKILL 更名**：`agent-12factors` → `ag-12factors`（含 `.agent`／`.claude`／`.cline`／`.codex`／`.xyber` 五個目錄下的資料夾名稱、frontmatter `name`、所有指令前綴 `/agent-12factors` → `/ag-12factors`、報表存放路徑 `.runtime/agent-12factors/` → `.runtime/ag-12factors/`）。
- **指令命名改為原則友善命名**：12 項原則指令由 `factor-01` ~ `factor-12` 編號命名，改為依各原則語意命名，對照如下：
  - `factor-01` → `nl-to-tools`（Natural Language to Tool Calls）
  - `factor-02` → `own-prompts`（Own Your Prompts）
  - `factor-03` → `own-context`（Own Your Context Window）
  - `factor-04` → `structured-tools`（Tools Are Just Structured Outputs）
  - `factor-05` → `unify-state`（Unify Execution State And Business State）
  - `factor-06` → `pause-resume`（Launch/Pause/Resume With Simple APIs）
  - `factor-07` → `contact-humans`（Contact Humans With Tool Calls）
  - `factor-08` → `own-control-flow`（Own Your Control Flow）
  - `factor-09` → `compact-errors`（Compact Errors Into Context Window）
  - `factor-10` → `small-agents`（Small, Focused Agents）
  - `factor-11` → `trigger-anywhere`（Trigger From Anywhere, Meet Users Where They Are）
  - `factor-12` → `stateless-reducer`（Make Your Agent A Stateless Reducer）
- 報告檔名格式由 `report-factor-<NN>-<timestamp>.md` 改為 `report-<指令名稱>-<timestamp>.md`。
- 屬破壞性介面變更（SKILL 名稱＋指令名稱＋報表路徑皆變動），依語意化版本規則列為 MAJOR：`1.0.0` → `2.0.0`。
- 更新前舊版內容已備份於 `versions/SKILL-v1.0.0-20260807.md`、`versions/README-v1.0.0-20260807.md`。

## v1.0.0 — 2026-08-07 09:24

- 首次建立本 SKILL。
- 依 [humanlayer/12-factor-agents](https://github.com/humanlayer/12-factor-agents) 的 12 項原則，建立 `factor-01` ~ `factor-12` 檢查指令、`help` 指令、`check-all` 總覽指令。
- 每個指令皆支援 `gen-report` 參數，決定是否將檢查結果寫入 `.runtime/agent-12factors/<APP-NAME>/` 報表檔案。
- 建立版本與備份機制：`SKILL.md` frontmatter 記錄 `version`／`updated`，每次更新前於 `versions/` 備份舊版內容，並於本檔案新增版本紀錄。
- 同步建立於 `.agent`、`.claude`、`.cline`、`.codex`、`.xyber` 五個 Agent 的 `skills/agent-12factors/` 目錄，內容完全一致。
