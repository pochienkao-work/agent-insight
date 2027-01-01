# app-creator 版本異動歷程

紀錄 `app-creator` SKILL 每次更新的版本號、日期與異動內容。**只增不改**：新版本紀錄一律加在最上方，既有歷史紀錄不得刪除或覆寫。更新前的舊版備份存放於 `versions/`，詳見 `SKILL.md`〈版本與備份機制〉。

## v1.0.0 — 2026-12-02

- 初版。參考 `dev-pilot` 的子指令與參數化作法，提供 `help`、`new`、`check`、`update`。
- `new`：依目標（`--goal`）與技術棧（`--stack`）在 `apps/<APP-NAME>/` 建立 `AGENTS.md`、`CLAUDE.md`、`README.md`，並更新根目錄 `AGENTS.md` 的〈產品索引〉與〈Repository Structure〉；支援 `--type`、`--dir`、`--data`、`--dry-run`。
- 只建立文件骨架，不實作程式碼；寫入前須預覽並取得使用者確認。
- 同步範圍：`.claude`、`.agent`、`.codex`、`.xyber`。
