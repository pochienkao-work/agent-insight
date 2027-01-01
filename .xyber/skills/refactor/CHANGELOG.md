# refactor 版本異動歷程

紀錄 `refactor` SKILL 每次更新的版本號、日期與異動內容。**只增不改**：新版本紀錄一律加在最上方，既有歷史紀錄不得刪除或覆寫。每次更新前的舊版 `SKILL.md`／`README.md` 備份存放於同目錄 `versions/` 子目錄，詳見 `SKILL.md`〈版本與備份機制〉。

## v1.2.0 — 2026-08-18 22:14

- **調整 `quick` 輕量紀錄的每筆格式**：由單行 `HH:mm | 範圍 | 修改檔案 | 驗證 | 摘要` 改為多行區塊，欄位固定為「時間、問題描述、執行範圍、修改檔案、驗證、摘要」六項——原本的「範圍」拆成「問題描述」（使用者下達的原始重構描述或問題陳述，未指定範圍時填「分析目前 git diff」）與「執行範圍」（實際分析後判斷需異動的檔案／模組）兩個欄位，讓紀錄更完整可查。
- **每筆紀錄之間須以空行分隔**：寫入方式新增規定，新紀錄不得緊接在前一筆之後，需空一行再開始下一筆，方便日後逐筆查閱。
- 對應調整：`SKILL.md`〈frontmatter description〉〈指令表格〉〈時間戳〉〈目錄結構〉〈`quick` 模式的限制〉〈`quick` 輕量紀錄〉章節的檔案路徑、寫入方式、每筆紀錄格式、範例說明；`README.md`〈快速開始〉〈輸出文件結構〉〈與 dev-pilot / debugger / code-reviewer 的分工〉〈注意事項〉同步更新範例與描述用語（「一行」改為「一筆」）。
- 屬 MINOR 版本：擴充了 `quick` 輕量紀錄必須記錄的欄位（新增「問題描述」）與格式規則（空行分隔），但既有 `quick`／`plan`／`modify`／`execute`／`verify`／`status` 指令介面與目錄結構不受影響、相容；已寫入的舊格式紀錄不會回溯改寫。
- 修改前已依〈版本與備份機制〉將舊版 `SKILL.md`／`README.md` 備份至 `versions/SKILL-v1.1.1-20260818.md`、`versions/README-v1.1.1-20260818.md`。

## v1.1.1 — 2026-08-18 21:31

- **調整 `quick` 輕量紀錄的檔案位置**：`quick` 模式的紀錄檔由 `.runtime/refactor/quick-log-<YYYYMMDD>.md`（平放在 `refactor/` 底下）改為 `.runtime/refactor/quick-logs/log-<YYYYMMDD>.md`（獨立的 `quick-logs/` 子目錄），讓 `quick` 的所有紀錄集中在同一個子目錄，與各 `<TASK-NAME>/` 重構任務目錄區隔更清楚；`quick-logs/` 目錄不存在時須先建立。
- 每行紀錄的格式（`HH:mm | 範圍 | 修改檔案 | 驗證 | 摘要`）、只追加不覆寫、同一天共用同一份檔案等既有行為不變，只調整檔案路徑。
- 對應調整：`SKILL.md`〈指令表格〉〈共同規則〉〈時間戳〉〈目錄結構〉〈`quick`〉〈`quick` 輕量紀錄〉章節內所有路徑；`README.md`〈輸出文件結構〉〈與 dev-pilot / debugger / code-reviewer 的分工〉〈注意事項〉同步更新路徑與目錄樹範例。
- 屬 PATCH 版本：僅調整紀錄檔案的存放路徑，不影響 `quick`／`plan`／`modify`／`execute`／`verify`／`status` 指令介面與行為。
- 修改前已依〈版本與備份機制〉將舊版 `SKILL.md`／`README.md` 備份至 `versions/SKILL-v1.1.0-20260818.md`、`versions/README-v1.1.0-20260818.md`。

## v1.1.0 — 2026-08-18 21:16

- **`quick` 模式新增輕量紀錄**：`quick` 執行完成後（無論是否套用修改，只要完成分析與回報）必須將本次執行摘要追加寫入 `.runtime/refactor/quick-log-<YYYYMMDD>.md`（依執行當天日期命名，同一天多次執行共用同一份檔案，只追加不覆寫）。每行格式為 `HH:mm | 範圍 | 修改檔案 | 驗證 | 摘要`，作為「有做過什麼修改」的最低限度存證，用來解決過去 `quick` 完全不落地任何檔案、事後無法查核的問題。
- 明確定義這份紀錄的定位：只是時間＋範圍＋結果的最低限度存證，不是重構報告；需要更完整的問題盤點、風險評估或驗證報告時仍應改用 `plan`/`execute`，不得把 `quick-log` 當成 `refactor-report.md` 的替代品。
- 對應調整：`SKILL.md`〈共同規則〉〈時間戳〉〈目錄結構〉〈`quick`〉章節新增〈`quick` 輕量紀錄〉小節；`README.md`〈工作流程一：quick〉〈輸出文件結構〉〈與 dev-pilot / debugger / code-reviewer 的分工〉〈注意事項〉同步更新，並補上紀錄格式範例。
- 屬 MINOR 版本：新增流程步驟與輸出檔案，既有 `quick`／`plan`／`execute`／`verify`／`status` 指令介面與 `<TASK-NAME>/` 目錄結構不受影響、相容。
- 修改前已依〈版本與備份機制〉將舊版 `SKILL.md`／`README.md` 備份至 `versions/SKILL-v1.0.0-20260818.md`、`versions/README-v1.0.0-20260818.md`。

## v1.0.0 — 2026-08-14 10:17

- **新建立 `refactor` SKILL**：把「重構」明確定義為「只改變程式碼內部結構、可讀性、重複度或效能，不改變外部可觀察行為」的工作，提供兩種運作模式：
  - `quick`：輕量單次執行，分析目前 `git diff` 或指定範圍，列出重構建議並直接套用，不建立 `.runtime/` 檔案，適合範圍明確、低風險的重構。
  - `plan`/`execute`/`verify`：完整生命週期，結構與運作方式參考 `dev-pilot`／`debugger` 的 `plan`/`execute` 分離哲學，核心工作目錄 `.runtime/refactor/<TASK-NAME>/`，核心文件 `refactor-plan.md`，適合跨多檔案或有風險的重構。
- **子指令**：`help`／`quick`（輕量單次重構）／`plan`（盤點問題、評估風險並建立重構計畫）／`modify`（調整既有重構計畫）／`execute`（依計畫實際修改程式碼，產出 `refactor-report.md`）／`verify`（重新驗證行為是否仍與重構前等價，產出 `verify-<timestamp>.md`）／`status`（顯示目前進度，不修改檔案）。
- **核心原則**：重構步驟中發現的 bug 或需求變更一律不得夾帶修正，只能記錄後導向 `debugger`（bug）或 `dev-pilot`（新功能／需求變更）；每個重構步驟完成後都必須嘗試驗證行為未改變，無法驗證時列為驗證缺口，不得宣稱已通過。
- **Agent 指派**：依重構涉及的程式碼類型動態指派 `sw-developer`（一般）、`llm-developer`（LLM/Agent 相關）、`cloud-developer`（雲端整合/外部服務），並保留 `code-reviewer`／`qc-qa`／`sw-expert` 作為問題輸入來源與品質/驗收複查角色。
- 建立版本與備份機制：`SKILL.md` frontmatter 新增 `version`／`updated` 欄位，比照 `debugger`／`report-writer` 的版本管理模式；修改前須先於 `versions/` 備份修改前的舊版內容，並於本檔案新增版本紀錄。
- `README.md` 新增〈與 dev-pilot / debugger / code-reviewer 的分工〉四方對照表，以及〈延伸建議〉章節（重構模式庫、自動化行為快照比對、與 code-reviewer 自動串接等尚未實作的未來方向）。
- 同步建立於 `.agent`、`.claude`、`.cline`、`.codex`、`.xyber` 五個 Agent 的 `skills/refactor/` 目錄，內容完全一致。
- 本次無需備份舊版 `SKILL.md`／`README.md`：SKILL 為首次建立，先前不存在任何已編號的版本可回溯備份。
