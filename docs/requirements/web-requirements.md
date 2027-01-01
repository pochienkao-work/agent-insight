# Agent Monitor Web Requirements

建置一個網站, 彙整管理所有使用者機器上使用Agent的狀況, 它的資料來源是由AgentMonitor所收集到的資料. 以下幾件基本的規格

1.Stack
後端: Python FastAPI
前端: Vue3 + Vite
Style: 參考Ynex的樣式, 並且修改成繁體中文
Database: PostgreSQL (基於AgentMonitor所建的Docker中的agent_monitor資料庫)

2.功能需求
(1)一般使用者
- Web User 登入
- Agent/專案等相關資料查詢(同AgentMonitor內功能, 不含設定)
- Web User 所屬的電腦名稱

(2)系統管理
- Web 使用者管理
- 編輯/刪除/新增Web User對應的電腦名稱及電腦內的使用者帳號