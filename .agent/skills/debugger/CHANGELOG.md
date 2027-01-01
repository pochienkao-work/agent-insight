# debugger 版本異動歷程

紀錄 `debugger` SKILL 每次更新的版本號、日期與異動內容。**只增不改**：新版本紀錄一律加在最上方，既有歷史紀錄不得刪除或覆寫。每次更新前的舊版 `SKILL.md`／`README.md` 備份存放於同目錄 `versions/` 子目錄，詳見 `SKILL.md`〈版本與備份機制〉。

## v1.0.0 — 2026-08-13 21:48

- **新建立 `debugger` SKILL**：參考 `dev-pilot` 的結構與流程（`plan`/`execute` 分離哲學），銜接 `dev-pilot` 實作後（或任何其他來源）發現的 bug 除錯，核心工作目錄 `.runtime/debugger/<CASE-NAME>/`，核心文件 `debug-plan.md`。
- **子指令**：`help`／`find`（找錯誤：定位根因並建立除錯計畫）／`modify`（調整既有除錯計畫）／`fix`（除錯：依計畫實際修改程式碼，產出 `debug-report.md`）／`verify`（重新驗證修復是否確實解決問題，產出 `verify-<timestamp>.md`）／`status`（顯示目前進度，不修改檔案）。
- `find` 對應使用者需求中的「找錯誤指令」，`fix` 對應「除錯指令」；兩者刻意分離（比照 `dev-pilot` 的 `plan`/`execute`），`find` 完成後停下等待使用者確認根因與除錯步驟，避免在方向未確認前就直接改動程式碼。
- 建立版本與備份機制：`SKILL.md` frontmatter 新增 `version`／`updated` 欄位，比照 `report-writer` 的版本管理模式；修改前須先於 `versions/` 備份修改前的舊版內容，並於本檔案新增版本紀錄。
- 明確規定修復後的程式碼直接修改在原始檔案位置，`.runtime/debugger/<CASE-NAME>/` 只存放過程紀錄與報告，不是程式碼本體存放位置，避免與一般文件型產出（如 `dev-pilot` 的 `step-*-output.md`）混淆。
- `README.md` 新增〈與 dev-pilot / code-reviewer 的分工〉對照表，以及〈延伸建議〉章節（`bisect`、根因模式庫、CI 整合等尚未實作的未來方向）。
- 同步建立於 `.agent`、`.claude`、`.cline`、`.codex`、`.xyber` 五個 Agent 的 `skills/debugger/` 目錄，內容完全一致。
- 本次無需備份舊版 `SKILL.md`／`README.md`：SKILL 為首次建立，先前不存在任何已編號的版本可回溯備份。
