# brainstorm 版本異動歷程

紀錄 `brainstorm` SKILL 每次更新的版本號、日期與異動內容。**只增不改**：新版本紀錄一律加在最上方，既有歷史紀錄不得刪除或覆寫。每次更新前的舊版 `SKILL.md` 備份存放於同目錄 `versions/` 子目錄，詳見 `SKILL.md`〈版本與備份機制〉。

## v1.0.0 — 2026-08-09 16:17

- 建立版本與備份機制：`SKILL.md` frontmatter 新增 `version`／`updated` 欄位；修改 `SKILL.md` 前須先於 `versions/` 備份修改前的舊版內容，並於本檔案（`CHANGELOG.md`）新增版本紀錄；同步規則擴充為連同 `CHANGELOG.md`、`versions/` 一併複製到 `.agent`／`.claude`／`.cline`／`.codex`／`.xyber` 五個目錄。
- 版本管理機制建立前，本 SKILL 已具備下列功能，一併納入本次 v1.0.0 起點（因先前無版本號可依附）：
  - `help`／`start`／`continue`／`challenge`／`structure`／`converge`／`status`／`handoff` 八個子指令。
  - 以 `.runtime/brainstorm/<SESSION-NAME>/idea.md`、`discussion.md` 追蹤單一頭腦風暴 session 的想法看板與討論紀錄。
  - `<APP-NAME>`（可選）用於指定發想情境，讀取既有 App 現況作為背景依據。
  - `structure`（架構性歸納，不做取捨）與 `converge`（收斂想法，做取捨）的分工，以及與 `req-analyst` 的銜接（`handoff`）。
- 本次無需備份舊版 `SKILL.md`：版本管理機制為首次建立，先前不存在任何已編號的版本可回溯備份。
