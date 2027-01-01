#!/usr/bin/env python3
"""Manage the cross-agent runtime for ppt-generator.

By default the runtime lives at <repo_root>/.runtime/ppt-generator, outside
any specific agent installation, so Codex, Claude Code, OpenClaw, Hermes
Agent, and other local agents can share one virtual environment for the PPTX
assembly and image post-processing dependencies (python-pptx, Pillow,
filelock). Set PPT_GENERATOR_HOME to override the location. This skill does
not call any image API directly; slide images come only from the host
agent's native image generation capability.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import subprocess
import sys
from typing import Iterable, Optional
import venv


FALLBACK_RUNTIME_HOME = "~/.ppt-generator-skill"


def _skill_root() -> Path:
    return Path(__file__).resolve().parents[1]


def _repo_root() -> Optional[Path]:
    # Skill layout is always <repo_root>/.<agent>/skills/<skill_name>, so the
    # repo root is three levels above the skill root.
    try:
        return _skill_root().parents[2]
    except IndexError:
        return None


def _default_runtime_home() -> Path:
    repo_root = _repo_root()
    if repo_root is not None:
        return repo_root / ".runtime" / _skill_root().name
    return Path(FALLBACK_RUNTIME_HOME).expanduser()


def _runtime_home() -> Path:
    override = os.getenv("PPT_GENERATOR_HOME")
    if override:
        return Path(override).expanduser()
    return _default_runtime_home()


def _venv_python(home: Path) -> Path:
    if os.name == "nt":
        return home / ".venv" / "Scripts" / "python.exe"
    return home / ".venv" / "bin" / "python"


def _requirements_path() -> Path:
    return _skill_root() / "requirements.txt"


def _die(message: str, code: int = 1) -> None:
    print(f"Error: {message}", file=sys.stderr)
    raise SystemExit(code)


def _ensure_dirs(home: Path) -> None:
    for child in (home, home / "cache", home / "logs"):
        child.mkdir(parents=True, exist_ok=True)


def _bootstrap(args: argparse.Namespace) -> int:
    home = _runtime_home()
    _ensure_dirs(home)
    python = _venv_python(home)
    if not python.exists():
        print(f"Creating virtual environment: {home / '.venv'}")
        venv.EnvBuilder(with_pip=True, clear=False).create(home / ".venv")
    else:
        print(f"Virtual environment already exists: {home / '.venv'}")

    requirements = _requirements_path()
    if not requirements.exists():
        _die(f"requirements.txt not found: {requirements}")

    cmd = [str(python), "-m", "pip", "install", "-r", str(requirements)]
    if args.upgrade:
        cmd.insert(4, "-U")
    print(f"Installing dependencies from: {requirements}")
    subprocess.run(cmd, check=True)
    print(f"Runtime ready: {home}")
    return 0


def _check_python_imports(python: Path) -> bool:
    if not python.exists():
        print(f"venv: missing ({python})")
        return False
    code = "import PIL, pptx, filelock; print('imports ok')"
    proc = subprocess.run(
        [str(python), "-c", code],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    if proc.returncode != 0:
        print("dependencies: missing or broken")
        if proc.stderr.strip():
            print(proc.stderr.strip())
        return False
    print("dependencies: ok")
    return True


def _doctor(args: argparse.Namespace) -> int:
    home = _runtime_home()
    print(f"runtime home: {home}")
    print(f"venv python: {_venv_python(home)}")

    ok = _check_python_imports(_venv_python(home))
    return 0 if ok else 1


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Manage the ppt-generator shared runtime")
    subparsers = parser.add_subparsers(dest="command", required=True)

    bootstrap = subparsers.add_parser("bootstrap", help="Create shared venv and install deps")
    bootstrap.add_argument("--upgrade", action="store_true")
    bootstrap.set_defaults(func=_bootstrap)

    doctor = subparsers.add_parser("doctor", help="Check the shared runtime environment")
    doctor.set_defaults(func=_doctor)

    return parser


def main(argv: Optional[Iterable[str]] = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
