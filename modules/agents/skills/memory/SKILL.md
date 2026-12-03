---
name: memory
description: Recover prior work and context from past agent sessions with Memex and from David's personal Markdown notes.
disable-model-invocation: true
---

# Memory

Recover the smallest set of sources that answers the question, and cite them.

## Past agent sessions

Memex indexes local Claude, Codex, Pi, and other agent transcripts. Always pass `--non-interactive`.

- Recent work in this repository: `memex sessions --cwd . --limit 50 --non-interactive`
- Exact paths, errors, commands, or phrases: `memex search "<terms>" --non-interactive`
- Fuzzy wording: add `--mode hybrid`, or `--query "<rephrasing>"` for more views
- Narrow with `--cwd`, `--source`, `--since`, `--unique-session`, and `--limit`
- Read hits with `memex context --record-id <id>` or `memex session <session_id>`
- If results look stale or empty, run `memex index` once and retry
- Check `memex <command> --help` for anything else

Stop after two reformulations. Transcripts record what happened then, not what is true now; verify against the current code.

## Personal notes

`~/projects/personal` holds current notes, projects, and decisions. Read its `AGENTS.md` for the layout. Each folder's `README.md` gives status and decisions.

- Search with `rg -i "<terms>" ~/projects/personal`
- Check recent changes with `git -C ~/projects/personal log --oneline -20`

Prefer these notes over transcripts for current state and decisions.
