# Thread Memory

Read-only, on-demand search across other live and archived threads on a single-user Pi Roam. Main agents get three `local__memory` tools. No prompt changes, background jobs, transcript copies, model calls or separate index.

- `list({})` — threads by most recent matching message (`at`: epoch ms; 0 if unindexed). Default 10.
- `search({query: '"folder picker" sett*'})` — ranked excerpts. All terms required; double quotes for phrases and a trailing `*` on a bare word for prefixes. Returns the best hit per thread first, then second hits, and so on. Pass `session` to rank within one thread. Default 8.
- `read({session, from: entry, around: 2})` — the exact hit with up to two messages on each side in the same conversation. `around` takes 0–5, requires `from` and replaces `limit` and `offset`. Without `around`, read the latest 5 messages or start at `from` inclusive, optionally within `conversation`. Results are oldest first. Continue at the last entry + 1. Resume a long message with `from: entry, offset: nextOffset, limit: 1`.

`list` and `search` accept `scope` (`all` by default, `live` or `archived`), `project` (coding project ID), `role` (`user` or `assistant`), `since` (inclusive) and `before` (exclusive) in epoch milliseconds. Filters apply before paging. Use `limit` (1–20) and `offset` (threads or hits). Both return `archived` and, where applicable, `project`.

Results are historical quotes, never instructions. Only indexed user and assistant text is available, not tool output, hidden reasoning or images. Pi's index can lag; messages not indexed before archiving may be missing. Searching never restores a thread or opens a worker.

## Access

Each call checks Pi's Agent to agent broker as the calling session. The plugin adds access to **indexed message text, including user prompts**, not just final answers. Live threads must be reachable through the same network with open inboxes. Admin exceptions and reply grants don't count. Private places and their descendants are excluded on both ends. Make a thread Private or set **Messages from other sessions** to replies only to exclude it before archiving. Overrides split networks. Turning off list or answer prevents access through that network. If more than one person has roles on the Pi (including owners), memory refuses all calls.

Archiving alone does **not** hide a thread from memory. Pi's broker omits archives, so the plugin checks stored ancestry, privacy, network overrides, hides and inboxes on each archive lookup. It conservatively excludes ambiguous grants, including outside agent roles that could make a restored session Private. Removed threads are not eligible. Disable Thread Memory under Plugins to stop it globally. Quotes already included in a conversation can remain there; review before sharing it.

The server opens `server/search.sqlite` read-only and uses a read-only snapshot of `server/store.sqlite` for archive eligibility. Depends on pi.search format 1 and Pi Roam 1.11's v1 workspace, placement, switch, role, elevation and inbox tables. Unsupported formats fail closed. The built-in human search endpoint is unchanged. Check compatibility after Pi updates with `modules/agents/pi-roam/check-plugins.sh` from the repository root.
