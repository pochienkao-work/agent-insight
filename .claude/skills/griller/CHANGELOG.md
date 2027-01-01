# griller 版本異動歷程

紀錄 `griller` SKILL 每次更新的版本號、日期與異動內容。**只增不改**：新版本紀錄一律加在最上方，既有歷史紀錄不得刪除或覆寫。每次更新前的舊版 `SKILL.md` 備份存放於同目錄 `versions/` 子目錄，詳見 `SKILL.md`〈版本與備份機制〉。

## v1.0.1 — 2026-11-04

- 措辭修正：刪除 `handoff` 備註中「使用者習慣稱為 start」的說法，不影響指令行為。
- 舊版備份：`versions/SKILL-v1.0.0-20261104.md`。
- 同步至五個 Agent 的 `skills/griller/` 目錄。

## v1.0.0 — 2026-11-04 22:09

- 首次建立 `griller`（提問淬鍊師）：
  - `help`／`start`／`continue`／`status`／`finalize`／`handoff` 子指令。
  - 以 `.runtime/griller/<SESSION-NAME>/` 追蹤 `brief.md`／`discussion.md`，透過「復述 → 找缺口 → 反問 → 收斂」多輪問答淬鍊答案。
  - Repo 關聯性判斷（訊號與讀檔驗證），分流為 A 無關、B 僅需資訊、C 短任務、D 多階計畫、E 其他 SKILL。
  - `handoff` 產出 `/dev-pilot quick`（C）或 `/dev-pilot plan`（D）指令；E 類建議 `/debugger`、`/refactor quick`、`/req-analyst start`。
- 無舊版可備份（首次建立）。
- 同步建立於 `.agent`、`.claude`、`.cline`、`.codex`、`.xyber` 五個 Agent 的 `skills/griller/` 目錄，內容完全一致。
