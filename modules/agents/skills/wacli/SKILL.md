---
name: wacli
description: Interact with WhatsApp. Read messages, sync/search WhatsApp history, or send messages via wacli.
disable-model-invocation: true
---

# wacli

Use `wacli` only when the user explicitly asks you to interact with WhatsApp or to sync/search WhatsApp history.

Use `wacli --help` and `wacli <command> --help` for the installed version's commands and flags.

- Sync the local database first, then use `--read-only --json` for reads and searches.
- Require an explicit recipient and message text, and confirm both before sending.
- If the contact, message, or search is ambiguous, ask a clarifying question.
- `messages show` requires both `--chat` and `--id`.
- `send text --message` is literal. Pass `--message-escapes` to interpret `\n`, `\r`, and `\t`. Verify the stored message with `messages show --json --full` when exact formatting matters.
