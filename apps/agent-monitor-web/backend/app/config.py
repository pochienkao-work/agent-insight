"""設定：全部由環境變數讀取；缺少必要設定時啟動即明確失敗。"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path


class ConfigError(RuntimeError):
    """必要設定缺漏或不合法。"""


def _load_dotenv(path: Path) -> None:
    """讀取簡單的 KEY=VALUE .env 檔；已存在的環境變數優先，不覆蓋。"""
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip("\"'"))


@dataclass(frozen=True)
class Settings:
    db_host: str
    db_port: int
    db_name: str
    db_user: str
    db_password: str
    secret_key: str
    default_timezone: str
    token_hours: int
    cookie_secure: bool
    web_schema: str = "web"
    auto_migrate: bool = True
    #: 是否啟動 Agent Coaching 的每日分析排程（AMW_COACH_SCHEDULER=false 關閉；測試與唯讀環境用）
    coach_scheduler: bool = True
    #: 資料為模擬／示範資料（AMW_COACH_SIMULATED=true）：Dashboard 與報告會明確標示『模擬』（spec FR-401、AGENTS.md）
    coach_simulated: bool = False

    def conninfo(self) -> str:
        # 密碼只在建立連線時使用，不進日誌
        return (
            f"host={self.db_host} port={self.db_port} dbname={self.db_name} "
            f"user={self.db_user} password={self.db_password}"
        )


_MIN_SECRET_LENGTH = 32
_IDENT = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
_PLACEHOLDERS = {"change-me", ""}
_REQUIRED = ("AMW_DB_USER", "AMW_DB_PASSWORD", "AMW_SECRET_KEY")


def load_settings(env: dict[str, str] | None = None) -> Settings:
    if env is None:
        backend_dir = Path(__file__).resolve().parent.parent
        _load_dotenv(backend_dir / ".env")
        env = dict(os.environ)

    missing = [k for k in _REQUIRED if env.get(k, "") in _PLACEHOLDERS]
    if missing:
        raise ConfigError(f"缺少必要設定（或仍為佔位值）：{', '.join(missing)}；請參考 .env.example")
    secret = env["AMW_SECRET_KEY"]
    if len(secret) < _MIN_SECRET_LENGTH:
        raise ConfigError(f"AMW_SECRET_KEY 長度至少 {_MIN_SECRET_LENGTH} 字元")
    try:
        port = int(env.get("AMW_DB_PORT", "5433"))
        hours = int(env.get("AMW_TOKEN_HOURS", "12"))
    except ValueError as e:
        raise ConfigError("AMW_DB_PORT／AMW_TOKEN_HOURS 必須為整數") from e
    schema = env.get("AMW_WEB_SCHEMA", "web")
    if not _IDENT.match(schema):
        raise ConfigError("AMW_WEB_SCHEMA 只能是小寫英文、數字與底線")
    return Settings(
        db_host=env.get("AMW_DB_HOST", "127.0.0.1"),
        db_port=port,
        db_name=env.get("AMW_DB_NAME", "agent_monitor"),
        db_user=env["AMW_DB_USER"],
        db_password=env["AMW_DB_PASSWORD"],
        secret_key=secret,
        default_timezone=env.get("AMW_DEFAULT_TIMEZONE", "Asia/Taipei"),
        token_hours=hours,
        cookie_secure=env.get("AMW_COOKIE_SECURE", "false").lower() == "true",
        web_schema=schema,
        auto_migrate=env.get("AMW_AUTO_MIGRATE", "true").lower() != "false",
        coach_scheduler=env.get("AMW_COACH_SCHEDULER", "true").lower() != "false",
        coach_simulated=env.get("AMW_COACH_SIMULATED", "false").lower() == "true",
    )
