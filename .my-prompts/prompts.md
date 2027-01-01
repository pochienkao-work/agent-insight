# Prompts

## AGENTS.md
這是一個有關於監控AI Agent用的Repo, 主要用於監控AI Agent, 例如Claude, Codex, Gemini, Copilot等AI Agent的即時使用情況，以提供使用者了解自己的AI Agent使用行為。

初期我會為每一種AI Agent做一個獨立的監控常駐程式, 例如ClaudeMonitor, CodexMonitor, GeminiMonitor, CopilotMonitor等。後期，希望能將其整併為統一的AI Agent使用監控程式。

請基於以上的目的更新AGENTS.md。


## AGENTS.md - Upgrade
我要將這個Repo 從目前的Agent Monitor 平台升級為 Agent Coaching Plaform, 
詳細內容參考 docs/plan/AGENT-COACH-DEV-PLAN.md,

請基於以上的調整更新AGENTS.md。



## SKILLs

建立一個SKILL, 名為 spec-reverse, 主要技能是掃描原始碼後, 產出
1.系統總覽文件(system-overview.md),
2.功能規格文件(functional-spec.md),
3.資料庫規格文件(schema-spec.md),
4.系統運作及作業流程文件(system-operation.md)

## Requirement

1.使用 app-creator 建立 agent-insight app.
2.agent-insight app 的功能要涵蓋 AgentMonitor, 但做一些調整
- 技術棧: Desktop 由 Electron 改為 Rust
- UI 與 Layout 維持與 AgentMonitor 相同
- 資料庫: 由直連 PostgreSQL 改為使用 本地SQLite 資料庫, 採非同步 HTTP/HTTPS 上報 agent-monitor-web
- AgentMonitorWeb 另外建立數據收集的 Ingest Service.

- 功能需求調整部分:
(1).將'提問歷史'與'Session 產出'進行合併, 以Session提問為主軸+Agent 回覆, 完整呈現在Agent 對話面板中看到的互動紀錄.
(2).新增基於專案做分類, 最好能區分對話的任務類別.

### Command
/app-creator new agent-insight --goal "agent-insight app 的功能要涵蓋 AgentMonitor, 但做一些調整:
(1).將'提問歷史'與'Session 產出'進行合併, 以Session提問為主軸+Agent 回覆, 完整呈現在Agent 對話面板中看到的互動紀錄.
(2).新增基於專案做分類, 最好能區分對話的任務類別."
-- stack "
- 技術棧: Desktop 由 Electron 改為 Rust
- UI 與 Layout 維持與 AgentMonitor 相同
- 資料庫: 由直連 PostgreSQL 改為使用 本地SQLite 資料庫, 採非同步 HTTP/HTTPS 上報 agent-monitor-web
- AgentMonitorWeb 另外建立數據收集的 Ingest Service.
"