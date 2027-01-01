"""上報批次的格式（schemaVersion 1）。

所有物件一律 extra="forbid"：工具執行結果、thinking、任務類別等本機專用欄位會被拒絕（422），不會默默寫入。
"""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

Source = Literal["claude-code", "codex", "gemini", "antigravity", "copilot"]
MAX_MESSAGES = 500
MAX_ITEMS = 5000


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", alias_generator=to_camel)


class Project(Strict):
    source: Source
    folder_key: str = Field(min_length=1, max_length=1024)
    display_path: str | None = Field(default=None, max_length=4096)


class Session(Strict):
    session_id: str = Field(min_length=1, max_length=256)
    source: Source
    folder_key: str = Field(min_length=1, max_length=1024)
    title: str | None = Field(default=None, max_length=2000)
    title_origin: Literal["ai", "custom"] | None = None
    first_ts: AwareDatetime | None = None
    last_ts: AwareDatetime | None = None
    is_subagent: bool = False
    parent_session_id: str | None = Field(default=None, max_length=256)
    agent_name: str | None = Field(default=None, max_length=512)


class Usage(Strict):
    input: int = Field(ge=0, lt=10**15)
    output: int = Field(ge=0, lt=10**15)
    cache_creation: int = Field(ge=0, lt=10**15)
    cache_read: int = Field(ge=0, lt=10**15)


class Part(Strict):
    line_uuid: str = Field(min_length=1, max_length=512)
    content: str


class ToolCall(Strict):
    tool_use_id: str = Field(min_length=1, max_length=512)
    name: str = Field(min_length=1, max_length=256)
    file_path: str | None = Field(default=None, max_length=4096)
    skill_name: str | None = Field(default=None, max_length=256)
    action_kind: Literal["test", "lint", "build", "commit"] | None = None
    input_text: str | None = Field(default=None, max_length=2000)


class Message(Strict):
    session_id: str = Field(min_length=1, max_length=256)
    external_id: str = Field(min_length=1, max_length=512)
    role: Literal["user", "assistant"]
    ts: AwareDatetime
    model: str | None = Field(default=None, max_length=256)
    skill: str | None = Field(default=None, max_length=256)
    request_id: str | None = Field(default=None, max_length=256)
    command: str | None = Field(default=None, max_length=256)
    sidechain: bool = False
    source: Source
    usage: Usage | None = None
    parts: list[Part] = Field(default_factory=list, max_length=MAX_ITEMS)
    tool_calls: list[ToolCall] = Field(default_factory=list, max_length=MAX_ITEMS)


class Batch(Strict):
    schema_version: Literal[1]
    hostname: str = Field(min_length=1, max_length=256)
    os_user: str = Field(min_length=1, max_length=256)
    projects: list[Project] = Field(default_factory=list, max_length=MAX_ITEMS)
    sessions: list[Session] = Field(default_factory=list, max_length=MAX_ITEMS)
    messages: list[Message] = Field(default_factory=list)
