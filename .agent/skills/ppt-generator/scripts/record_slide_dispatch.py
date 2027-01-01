#!/usr/bin/env python3
"""Record that a ppt-generator slide job was dispatched to a subagent.

Pass --reopen to re-dispatch a slide that already has a result (status
`recorded` or `blocked`), for example to fix one slide after the deck was
otherwise completed. Without --reopen, only a `pending` slide can be
dispatched, which is the normal first-pass dispatch flow.
"""

from __future__ import annotations

import argparse
from pathlib import Path

from slide_run_state import (
    deck_dir_from_target,
    find_slide,
    locked_jobs,
    now_iso,
    rel_to_deck,
    resolve_deck_path,
    set_run_status,
    sha256_file,
    update_jobs_run_status,
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("deck", help="Deck directory or slide_jobs.json")
    parser.add_argument("--slide", required=True, help="slide_01 or 1")
    parser.add_argument("--agent-id", required=True)
    parser.add_argument("--agent-nickname")
    parser.add_argument("--prompt-file", help="Prompt file path. Defaults to the job file in slide_jobs.json.")
    parser.add_argument(
        "--reopen",
        action="store_true",
        help="Allow re-dispatching a `recorded` or `blocked` slide (e.g. for a /fix pass) instead of requiring `pending`.",
    )
    args = parser.parse_args()

    deck_dir = deck_dir_from_target(args.deck)
    with locked_jobs(deck_dir) as jobs:
        slide = find_slide(jobs, args.slide)
        allowed_statuses = {"pending", "recorded", "blocked"} if args.reopen else {"pending"}
        if slide.get("status") not in allowed_statuses:
            expected = "pending, recorded, or blocked (with --reopen)" if args.reopen else "pending"
            raise SystemExit(f"{slide['slide_id']} must be {expected} before dispatch; got {slide.get('status')}")
        if args.reopen:
            slide.pop("result", None)
            slide.pop("blocker", None)

        prompt_ref = args.prompt_file or slide.get("job")
        if not prompt_ref:
            raise SystemExit(f"{slide['slide_id']} has no prompt job path.")
        prompt_path = resolve_deck_path(deck_dir, prompt_ref)
        try:
            prompt_path.relative_to(deck_dir)
        except ValueError as exc:
            raise SystemExit(f"Prompt file must live inside deck dir: {prompt_path}") from exc
        if not prompt_path.exists():
            raise SystemExit(f"Prompt file does not exist: {prompt_path}")

        slide["dispatch"] = {
            "agent_id": args.agent_id,
            "agent_nickname": args.agent_nickname,
            "prompt": rel_to_deck(deck_dir, prompt_path),
            "prompt_sha256": sha256_file(prompt_path),
            "dispatched_at": now_iso(),
        }
        slide["status"] = "dispatched"
        update_jobs_run_status(jobs)
        run_status = jobs.get("run_status")
    if run_status == "slides_dispatched":
        set_run_status(deck_dir, "slides_dispatched", "all slide jobs dispatched")
    print(f"{slide['slide_id']} -> dispatched")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
