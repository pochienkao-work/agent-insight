"""Agent Coaching 端到端驗證與截圖用的『模擬資料』：在示範資料庫 amw_demo 內補上 4 位虛構使用者的工作階段。
全部是去識別化的虛構資料（電腦名稱 SIM-*、帳號 sim*），**不是真實使用者**；畫面與報告會因 AMW_COACH_SIMULATED=true 標示「模擬」。
用法（先執行 demo_db.py create）：backend/.venv/Scripts/python scripts/coach_demo.py（需要 AMW_DB_USER／AMW_DB_PASSWORD）"""
import dataclasses
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))
import psycopg  # noqa: E402

from app.config import load_settings  # noqa: E402
from tests import seed  # noqa: E402

NAME = "amw_demo"
s = dataclasses.replace(load_settings({**os.environ, "AMW_SECRET_KEY": "x" * 32}), db_name=NAME)
NOW = datetime.now(timezone.utc)

PLANNER = [  # 規劃型：先規劃、拆解、要求測試、修正需求
    ("user", "請先規劃一下這個匯出功能的步驟，目標是讓使用者匯出報表，限制是不能改資料庫結構"),
    ("assistant", "以下是實作計畫：1. 分析現有查詢 2. 新增匯出服務 3. 加上單元測試"),
    ("user", "好，把它拆解成子任務，一次做一個"),
    ("assistant", "已拆解成三個子任務，先處理第一個"),
    ("user", "改成 CSV 格式，另外補充欄位說明"),
    ("assistant", "已調整。pytest: 12 passed"),
    ("user", "請跑測試並驗證結果，沒問題了謝謝"),
]
EXECUTOR = [  # 執行型：直接交辦、很少規劃
    ("user", "把登入按鈕改成藍色"), ("assistant", "已修改"), ("user", "再大一點"), ("assistant", "好了"), ("user", "可以"), ("assistant", "完成")
]
MIXED = [
    ("user", "為什麼這個查詢很慢？比較看看兩種索引方案的優缺點"), ("assistant", "方案 A 與方案 B 比較如下"), ("user", "選擇方案 A，請先列出步驟"),
    ("assistant", "計畫：1. 建立索引 2. 驗證"), ("user", "好")
]


def build(conn, host, osu, source, i, msgs, tools, skill=None, models=("model-x",)):
    sid = f"SIM-{osu}-{source}-{i}"
    pid = seed._project(conn, host, osu, source, f"{osu}-{source}-{i}", f"/sim/{osu}/{i}")
    start = NOW - timedelta(hours=3 * (i + 1) + (hash(osu) % 5))
    seed._session(conn, sid, pid, host, osu, source, f"模擬任務 {i}", start, start + timedelta(minutes=20))
    mids = []
    for k, (role, text) in enumerate(msgs):
        mids.append(seed._message(conn, sid, role, start + timedelta(minutes=2 * k), model=models[k % len(models)] if role == "assistant" else None,
                                  skill=skill if (role == "assistant" and skill) else None, text=text, source=source))
    for name, fp, sk in tools:
        seed._tool(conn, mids[1], name, file_path=fp, skill_name=sk)


with psycopg.connect(s.conninfo()) as conn:
    # simA：規劃／審查型，Claude Code，部分任務有 Skill 與委派
    for i in range(10):
        tools = [("Bash", None, None)] * 10 + [("update_plan", None, None)] + [("Edit", f"/sim/a/f{i}.py", None)] * (3 if i % 3 == 0 else 1)
        if i < 4:
            tools.append(("Skill", None, "qa-checker"))
        if i == 0:
            tools.append(("Task", None, None))
        build(conn, "SIM-A", "sima", "claude-code", i, PLANNER, tools, skill="qa-checker" if i < 4 else None, models=("model-x", "model-y") if i % 2 == 0 else ("model-x",))
    # simB：執行型，Codex
    for i in range(9):
        build(conn, "SIM-B", "simb", "codex", i, EXECUTOR, [("shell_command", None, None)] * 12 + [("apply_patch", None, None)])
    # simC：混合，Claude Code 與 Gemini，並有「被提及但沒呼叫」的 Skill
    for i in range(6):
        build(conn, "SIM-C", "simc", "claude-code", i, MIXED + [("user", "也請用 design-helper 看一下"), ("assistant", "好")], [("Bash", None, None)] * 11)
    for i in range(6):
        build(conn, "SIM-C", "simc", "gemini", i, MIXED, [("view_file", None, None)] * 6 + [("run_command", None, None)] * 5, models=(None,))
    # simD：只有 3 個任務（資料不足）
    for i in range(3):
        build(conn, "SIM-D", "simd", "claude-code", i, EXECUTOR[:4], [("Bash", None, None)])
    conn.commit()
print("coach demo data created (simulated)")
