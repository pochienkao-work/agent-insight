"""Agent Coaching（agent-coach-20261102）後端模組。

分層：identity（身分合併與去識別化代號）、audit（存取與異動稽核）、access（個人層級資料的授權）。
分析資料從唯讀池讀取 AgentMonitor 資料表；coach_* 結果只寫入 web schema（寫入池）。
"""
