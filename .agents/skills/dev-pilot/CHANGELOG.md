# dev-pilot 版本異動歷程

紀錄 `dev-pilot` SKILL 每次更新的版本號、日期與異動內容。**只增不改**：新版本紀錄一律加在最上方，既有歷史紀錄不得刪除或覆寫。每次更新前的舊版 `SKILL.md`／`README.md` 備份存放於同目錄 `versions/` 子目錄，詳見 `SKILL.md`〈版本與備份機制〉。

## v1.3.0 — 2026-09-13 11:55

- **新增〈DB schema 變更提醒〉章節**：源自實際案例（`.runtime/debugger/recordings-list-500-20260913/`）——一次 `quick` 任務新增了資料表欄位並建立 Alembic migration 檔案，但未套用到正式資料庫，導致正式環境查詢該資料表的功能全面 500。新增規則明確區分「建立 migration 檔案」與「套用 migration 到目標環境」是兩個必須分開確認的動作，未套用時必須明確標示為殘留風險，不得略過。
- **`quick` 模式**：步驟 3（風險摘要）與步驟 6（最終總結）新增 DB schema 變更時的套用狀態提醒；`quick-logs` 紀錄的「驗證」欄位需一併註明 migration 套用狀態（範例：「驗證缺口：migration 已建立但尚未套用到正式環境」）。
- **`plan`/`execute` 模式**：規劃步驟時，DB schema 變更相關步驟須包含「套用 migration 到目標環境」的子任務或獨立步驟；`step-<NNN>-output.md` 與 `summary.md` 須記錄套用狀態，未套用不得標示步驟為 `✅ done`，須列為明確殘留風險。
- 對應調整：`SKILL.md`〈共同規則〉後新增〈DB schema 變更提醒〉章節；〈`quick`〉步驟 3、6；〈`plan`〉步驟 2；〈`execute`〉步驟 4、5 加入交叉引用。`README.md` 本次未調整（原無 DB/migration 相關範例）。
- 屬 MINOR 版本：新增判斷基準與流程提醒，既有 `quick`／`plan`／`modify`／`execute`／`diagnose` 指令介面與目錄結構不受影響、相容。
- 修改前已依〈版本與備份機制〉將舊版 `SKILL.md` 備份至 `versions/SKILL-v1.2.0-20260913.md`（本次未修改 `README.md`，未備份）。

## v1.2.0 — 2026-08-18 22:06

- **調整 `quick` 輕量紀錄的每筆格式**：由單行 `HH:mm | 範圍 | 修改檔案 | 驗證 | 摘要` 改為多行區塊，欄位固定為「時間、問題描述、執行範圍、修改檔案、驗證、摘要」六項——原本的「範圍」拆成「問題描述」（使用者下達的原始任務描述，保留原意）與「執行範圍」（實際分析後判斷需異動的檔案／模組）兩個欄位，讓紀錄更完整可查。
- **每筆紀錄之間須以空行分隔**：寫入方式新增規定，新紀錄不得緊接在前一筆之後，需空一行再開始下一筆，方便日後逐筆查閱。
- 對應調整：`SKILL.md`〈`quick` 輕量紀錄〉章節的檔案路徑、寫入方式、每筆紀錄格式、範例說明；`README.md`〈快速開始〉〈輸出文件結構〉〈注意事項〉同步更新範例與描述用語（「一行」改為「一筆」）。
- 屬 MINOR 版本：擴充了 `quick` 輕量紀錄必須記錄的欄位（新增「問題描述」）與格式規則（空行分隔），但既有 `quick`／`plan`／`modify`／`execute`／`diagnose` 指令介面與目錄結構不受影響、相容；已寫入的舊格式紀錄不會回溯改寫。
- 修改前已依〈版本與備份機制〉將舊版 `SKILL.md`／`README.md` 備份至 `versions/SKILL-v1.1.1-20260818.md`、`versions/README-v1.1.1-20260818.md`。

## v1.1.1 — 2026-08-18 21:28

- **調整 `quick` 輕量紀錄的檔案位置**：`quick` 模式的紀錄檔由 `.runtime/dev-pilot/quick-log-<YYYYMMDD>.md`（平放在 `dev-pilot/` 底下）改為 `.runtime/dev-pilot/quick-logs/log-<YYYYMMDD>.md`（獨立的 `quick-logs/` 子目錄），讓 `quick` 的所有紀錄集中在同一個子目錄，與各 `<PLAN-NAME>/` 計畫目錄區隔更清楚；`quick-logs/` 目錄不存在時須先建立。
- 每行紀錄的格式（`HH:mm | 範圍 | 修改檔案 | 驗證 | 摘要`）、只追加不覆寫、同一天共用同一份檔案等既有行為不變，只調整檔案路徑。
- 對應調整：`SKILL.md`〈指令表格〉〈共同規則〉〈時間戳〉〈目錄結構〉〈`quick`〉〈`quick` 輕量紀錄〉章節內所有路徑；`README.md`〈快速開始〉〈輸出文件結構〉〈注意事項〉同步更新路徑與目錄樹範例。
- 屬 PATCH 版本：僅調整紀錄檔案的存放路徑，不影響 `quick`／`plan`／`modify`／`execute`／`diagnose` 指令介面與行為。
- 修改前已依〈版本與備份機制〉將舊版 `SKILL.md`／`README.md` 備份至 `versions/SKILL-v1.1.0-20260818.md`、`versions/README-v1.1.0-20260818.md`。

## v1.1.0 — 2026-08-18 21:22

- **新增 `quick`（輕量單次開發）子指令**：比照 `refactor` SKILL 的 `quick` 模式，適合範圍明確、影響有限、可以一次做完的小型開發任務，直接分析並套用修改，不建立 `plan.md`／`step-*-output.md`／`summary.md` 等完整計畫檔案結構。
- **`quick` 新增輕量紀錄**：執行完成後（無論是否套用修改，只要完成分析與回報）必須將本次執行摘要追加寫入 `.runtime/dev-pilot/quick-log-<YYYYMMDD>.md`（依執行當天日期命名，同一天多次執行共用同一份檔案，只追加不覆寫）。每行格式為 `HH:mm | 範圍 | 修改檔案 | 驗證 | 摘要`，解決過去只有 `plan`/`execute` 完整流程、小修改沒有留存紀錄的落差。
- 明確定義 `quick` 的邊界：發現任務本質是修 bug 應改用 `/debugger`；本質是不改變外部行為的結構調整應改用 `/refactor quick`；範圍或風險超出預期時應停下建議改用 `plan`；`quick-log` 只是最低限度存證，不是 `plan.md`／`summary.md` 的替代品。
- 對應調整：`SKILL.md`〈指令〉〈共同規則〉〈時間戳〉〈目錄結構〉新增 `quick` 相關內容，並新增〈`quick`（輕量單次開發）〉〈`quick` 輕量紀錄〉兩個章節；`README.md`〈適用場景〉〈快速開始〉〈參數說明〉〈輸出文件結構〉〈注意事項〉同步更新，並補上執行範例與紀錄格式範例。
- 屬 MINOR 版本：新增子指令與輸出檔案，既有 `plan`／`modify`／`execute`／`diagnose` 指令介面與 `<PLAN-NAME>/` 目錄結構不受影響、相容。
- 修改前已依〈版本與備份機制〉將舊版 `SKILL.md`／`README.md` 備份至 `versions/SKILL-v1.0.0-20260818.md`、`versions/README-v1.0.0-20260818.md`。

## v1.0.0 — 2026-08-13 23:44

- 建立版本與備份機制：`SKILL.md` frontmatter 新增 `version`／`updated` 欄位，比照 `debugger`／`repo-update` 的版本管理模式；修改 `SKILL.md`／`README.md` 前須先於 `versions/` 備份修改前的舊版內容，並於本檔案（`CHANGELOG.md`）新增版本紀錄；新增〈與其他 SKILL 目錄的同步〉章節，明確規定同步複製到 `.agent`／`.claude`／`.cline`／`.codex`／`.xyber` 五個目錄。
- 版本管理機制建立前，本 SKILL 已具備下列功能，一併納入本次 v1.0.0 起點（因先前無版本號可依附）：
  - `help`／`plan`／`modify`／`execute`／`diagnose` 五個子指令，核心工作文件為 `.runtime/dev-pilot/<PLAN-NAME>/plan.md`。
  - `execute` 支援 `manual`／`auto` 模式，失敗時強制暫停等待使用者決策；具備〈執行續跑判定〉機制偵測疑似中斷的步驟。
  - 程式碼審查已抽離為獨立的 `code-reviewer` SKILL，`dev-pilot` 本身不再提供 `review` 子指令；`modify` 會優先讀取 `.runtime/code-reviewer/<PLAN-NAME>/` 下最新的 report 作為調整依據。
- 本次無需備份舊版 `SKILL.md`／`README.md`：版本管理機制為首次建立，先前不存在任何已編號的版本可回溯備份。
