# app-creator 使用說明

`app-creator` 依 App 的目標與技術棧，在 `apps/` 底下建立新 App 的目錄與說明文件（`AGENTS.md`、`CLAUDE.md`、`README.md`），並同步更新根目錄 `AGENTS.md` 的產品索引。只建立文件骨架，不實作功能程式碼。規則以 [SKILL.md](SKILL.md) 為準，本檔提供範例。

## 指令速查

```
/app-creator help [new|check|update]
/app-creator new <APP-NAME> --goal "<目標>" --stack "<技術棧>" [--type <類型>] [--dir <子目錄>] [--data] [--dry-run]
/app-creator check <APP-NAME>
/app-creator update <APP-NAME> [--goal "<新目標>"] [--stack "<新技術棧>"] [--dry-run]
```

## 範例

建立一個 Web＋API 的 App，並預覽但不寫入：

```
/app-creator new lab-cleaner --goal "讓資料管理者清洗檢驗資料並檢視前後差異" --stack "Vue 3 + FastAPI + PostgreSQL 17" --type web+api --dry-run
```

確認預覽後正式建立（需要開發環境資料目錄）：

```
/app-creator new lab-cleaner --goal "讓資料管理者清洗檢驗資料並檢視前後差異" --stack "Vue 3 + FastAPI + PostgreSQL 17" --type web+api --data
```

預期產出：

```
apps/lab-cleaner/
  AGENTS.md      # 產品脈絡：目標、範圍、現況、技術棧、階段、待確認事項
  CLAUDE.md      # 內容為 @AGENTS.md
  README.md      # 開發者說明：目標、技術棧、目錄、快速開始（待實作）、文件連結
  api/           # 含 .gitkeep 與簡要 README.md
  web/
data/lab-cleaner-data/   # 僅 --data 時建立，並先更新 .gitignore
```

並在根目錄 `AGENTS.md` 的〈產品索引〉與〈Repository Structure〉新增對應內容。

## 典型流程

1. `new ... --dry-run`：檢視預覽與待確認事項。
2. 確認後執行 `new`（不帶 `--dry-run`）。
3. 補齊 AGENTS.md〈待確認事項〉。
4. `req-analyst` 產出需求 → `sw-expert` 產出架構 → 使用者確認 → `dev-pilot plan` 實作。
5. 目標或技術棧變動時用 `update`；定期用 `check` 檢查文件與索引是否一致。

## 注意事項

- `<APP-NAME>` 須為 kebab-case，且不得與既有 App 同名；既有目錄不會被覆寫。
- 目標或技術棧未提供時會先詢問，不會自行假設；不確定的項目標為「待確認」。
- 新 App 現況一律為「規劃中（僅文件）」，不宣稱任何功能已實作。
- 變更根目錄 `AGENTS.md` 只限〈產品索引〉與〈Repository Structure〉兩處。
- 修改本 SKILL 須依 SKILL.md〈版本與備份機制〉備份、遞增版本，並同步 `.agent`、`.claude`、`.codex`、`.xyber` 四個 skills 目錄。
