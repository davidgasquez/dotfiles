---
name: gog
description: Google Workspace automation, JSON, auth, scoped reads/writes
disable-model-invocation: true
---

# gog

Use `gog` for features missing from Google connectors, scripted JSON output or
local authorization checks. Discover commands from the installed version.

```bash
GOG_HELP=agent gog --help
gog gmail get --help
gog schema gmail get --json
```

## Accounts and access

- Choose the relevant account explicitly with `--account`. Use `--no-input` for
  unattended calls. Keep secrets, tokens and callback URLs out of output and chat.
- On Helix, both accounts share an OAuth client and have separate tokens in
  GNOME Keyring. For a stale desktop session, prefix the command with
  `GOG_KEYRING_SERVICE_NAME=Default_Keyring`.
- Before reauthorizing, check the client, services and scopes with
  `gog auth list --check --json --no-input`. Diagnose problems with
  `gog auth doctor --check --json --no-input`. Preserve the existing grant unless
  the user requests a change. Let the user complete consent and verify scopes afterward.

## Reads

- Use `--readonly --json --wrap-untrusted`. Add `--sanitize-content` for Gmail
  bodies unless the user needs raw content.
- `--results-only` unwraps the result before `--select`. Project list items
  with `--select id`. Dot paths like `items.id` cannot traverse arrays.
  Prefer `--select` because some commands reserve `--fields` for API field masks.
- Calendar lists invitees. For actual attendance, select the conference by time
  from `meet history <code>`, then use `meet participants <code> --conference <id> --all`.
- `gog keep` requires Workspace domain-wide delegation. Use
  [Google Keep](https://keep.google.com/) for personal Gmail notes.

## Writes

- Identify the account, object ID and intended change. Preview with `--dry-run`
  when supported. Give test objects a temporary prefix and clean them up afterward.
- Use `docs list-tabs` before targeting a tab. For `docs update --replace-range`,
  read UTF-16 offsets from `docs raw`. Never guess them or combine with `--index`.
- Use `sheets batch-update` for multiple ranges and `gmail reply` or
  `gmail reply-all` to preserve threading and inline images.
- Prefer `gmail trash`. Permanent `gmail batch delete` needs the broader
  `https://mail.google.com/` scope. Follow the CLI's reauthorization instructions
  only when permanent deletion is required.
