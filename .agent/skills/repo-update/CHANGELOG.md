# repo-update 版本異動歷程

紀錄 `repo-update` SKILL 每次更新的版本號、日期與異動內容。**只增不改**：新版本紀錄一律加在最上方，既有歷史紀錄不得刪除或覆寫。每次更新前的舊版 `SKILL.md` 備份存放於同目錄 `versions/` 子目錄，詳見 `SKILL.md`〈版本與備份機制〉。

## v1.2.0 — 2026-09-13 23:13

- `release <APP-NAME>` 取得套件版號的來源，由僅支援 `package.json`（Node.js）擴充為同時支援 `pyproject.toml`（Python，優先讀取 `[project].version`，找不到再讀取 `[tool.poetry].version`），排除範圍新增 `.venv/`、`venv/` 等虛擬環境目錄。
- 找到多個版號來源檔案時（例如前端 `frontend/package.json` 與後端 `backend/pyproject.toml` 並存，代表前後端各自獨立維護版號）的處理規則不變：原樣並列全部檔案路徑與版號，不可自行擇一、合併或臆測，也不會將兩者同步為單一版號——前後端版號治理仍是使用者手動職責，不屬本 SKILL 範圍。
- 同步調整〈release <APP-NAME>〉流程步驟 5、〈RELEASE-NOTES.md 檔案結構〉標題格式與範例、〈指定 App（release <APP-NAME>）專屬注意事項〉、〈溝通〉等相關敘述，反映新的雙格式版號偵測邏輯。
- 修改前的 `SKILL.md`（v1.1.0）已備份至 `versions/SKILL-v1.1.0-20260913.md`。

## v1.1.0 — 2026-08-13 17:28

- `release <APP-NAME>` 產生的 `RELEASE-NOTES.md` 條目新增「新版功能說明」段落：將該版本差異摘要改寫為功能導向敘述，與原本逐字保留的「異動明細」段落並列，兩者皆源自 `repo-update_<APP-NAME>.md` 既有差異紀錄，不引入摘要以外的新資訊。
- 同步調整〈release <APP-NAME>〉流程步驟 6、〈RELEASE-NOTES.md 檔案結構〉範例、〈共同規則〉與〈指定 App（release <APP-NAME>）專屬注意事項〉等相關敘述與範例，反映新的兩段式條目格式。
- 修改前的 `SKILL.md`（v1.0.0）已備份至 `versions/SKILL-v1.0.0-20260813.md`。

## v1.0.0 — 2026-08-07 12:35

- 建立版本與備份機制：`SKILL.md` frontmatter 新增 `version`／`updated` 欄位；修改 `SKILL.md` 前須先於 `versions/` 備份修改前的舊版內容，並於本檔案（`CHANGELOG.md`）新增版本紀錄；同步規則擴充為連同 `CHANGELOG.md`、`versions/` 一併複製到 `.agent`／`.claude`／`.cline`／`.codex`／`.xyber` 五個目錄。
- 版本管理機制建立前，本 SKILL 已具備下列功能，一併納入本次 v1.0.0 起點（因先前無版本號可依附）：
  - `help`／`scan [<APP-NAME>]`／`update [<APP-NAME>]`／`status [<APP-NAME>]`／`release <APP-NAME>` 五個子指令。
  - Repo 全域與指定 App 兩種範圍，各自獨立的差異紀錄檔（`.runtime/repo-update/repo-update.md`、`repo-update_<APP-NAME>.md`）與版本號序列。
  - `release <APP-NAME>` 會於 Release Notes 標題附加來源 App 的 `package.json` 版號（找到唯一檔案時），此為版本管理機制建立前最近一次的功能異動。
- 本次無需備份舊版 `SKILL.md`：版本管理機制為首次建立，先前不存在任何已編號的版本可回溯備份。
