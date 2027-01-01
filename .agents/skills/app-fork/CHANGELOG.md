# CHANGELOG: app-fork

## v1.0.0 — 2026-09-18
- 初版建立。提供 `copy`（依 .gitignore 基準複製 App 目錄，`--keep-git` 參數控制暫時 git init 是否保留）、`rename`（品牌字串取代，逐項確認後寫入）、`status` 三個子指令。
- 分割與改名歷程紀錄集中存放於 `.runtime/app-fork/<APP-NAME>.md`。
