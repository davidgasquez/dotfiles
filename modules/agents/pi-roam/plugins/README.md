# David’s Pi Roam plugins

Home Manager links `~/.config/pi/plugins/` to this checkout. Edits take effect with **Apply**, without rebuilding NixOS. Each folder is an independent plugin. Pi Roam discovers it directly from `plugin.json`; do not register the same folder again as a local source.

| Plugin | What it does | Plugin ID |
| --- | --- | --- |
| [Annotations](annotations/README.md) | Select text in a reply and add it to the draft with a note. | `david.annotations` |
| [Antigravity](antigravity/README.md) | Use the official `agy acp` agent from the stock model picker, with native history, sandboxed commands, Pi tools via MCP and one-time approvals. | `david.antigravity` |
| [Auto-commit](auto-commit/README.md) | Ask a subagent to review, commit and push changes from a sidebar thread, `/commit` or Ctrl+Shift+G. | `david.auto-commit` |
| [Background Tasks](next-prompt/README.md) | Auto Title and Next Prompt share a model and thinking level independent of chat. | `david.next-prompt` |
| [Catppuccin Frappé](catppuccin/README.md) | Styles the dark UI, sidebar, composer and activity summaries. | `david.catppuccin` |
| [Chrome](browser/README.md) | Lets the main agent control signed-in Chrome tabs through the Playwright Extension. Off by default. | `david.browser` |
| [Delegates](delegates/README.md) | Start and follow Coding tasks from `roam`, Grok Bot and ChatGPT. Connect or revoke clients in Global settings under This Pi. | `david.delegates` |
| [Drafts](drafts/README.md) | Lists unsent first messages in Coding until sent or discarded. Uses the [native draft bridge](../composer-drafts.patch). | `david.drafts` |
| [Duplicate Session](duplicate-session/README.md) | Lets owners copy an idle session’s main conversation into a private session. | `david.duplicate` |
| [Edit Message](edit-message/README.md) | Rewinds the shared chat to just before a prompt and opens it in the composer. Files and tool effects stay unchanged. | `david.edit-message` |
| [Fast Sessions](fast-sessions/README.md) | Keeps unarchived sessions ready in the owner’s browser. | `david.fast-sessions` |
| [Git Status](git-status/README.md) | Shows uncommitted +/− counts on local project rows via Project Icons. | `david.git-status` |
| [Inline Media](inline-media/README.md) | Previews images, audio and video in chat and the composer. | `local.inline-media` |
| [Inline Widgets](inline-widgets/README.md) | Embeds interactive, themed HTML widgets in replies. | `david.inline-widgets` |
| [Model Picker](model-picker/README.md) | Browse providers, search models and choose a thinking level in one menu. | `david.model-picker` |
| [OpenAI Codex](openai/README.md) | Request Fast mode, with optional persistent reasoning for GPT-6.3 Astra. | `david.openai` |
| [Project Icons](project-icons/README.md) | Shows icons across Coding. Agents with Rename can set a project default below personal choices. | `david.project-icons` |
| [Session Keys](session-keys/README.md) | Adds session navigation and archive shortcuts and copies session mentions from the sidebar. | `david.sessionkeys` |
| [Sidebar Chevron](sidebar/README.md) | Keeps workspace icons visible and adds a new-session button to project rows. | `david.sidebar` |
| [Thread Memory](memory/README.md) | Lets agents and subagents search all indexed threads, including private and archived ones. For a trusted personal Pi only. | `local.memory` |
| [Usage](usage/README.md) | Shows token history, cache and estimated model costs across sessions, plus Codex and Antigravity limits. Click the gauge beside Inbox or search for Usage in the command menu. | `david.usage` |
| [Voice](voice/README.md) | Record, preview and send audio directly to GPT-6.3 Astra on OpenAI Codex. | `david.voice` |
| [Web](web/README.md) | Searches with the conversation’s OpenAI Codex account and reads public pages as Markdown. | `local.web` |

Agent actions use `david__browser__tools`, `local__web`, `local__memory`, `local__inline_media` and `david__project_icons`. Chrome and Web have per-place switches under **Settings → Agent tools**. Thread Memory is global. Before sharing this personal Pi, disable it under **Plugins** and remove the independent Viewer default in `modules/agents/pi-roam/package.nix`: agents can read other live sessions (including private ones) through native `@` mentions even without Thread Memory. Pi Roam reserves `pi.*` for shipped plugins.

## Local diagnostics

On the desktops `pi-roam.service` sends stderr to the systemd journal and discards stdout (which can contain an owner sign-in link). After changing the unit, restart it between sessions or log out and back in; **Apply** alone does not reopen stderr. Journald manages rotation and cleanup under the shared limits in `hosts/common.nix`. No plugin log files or collector are needed.

```sh
# Core operations across local plugins, then just Auto Title and Next Prompt
journalctl --user -u pi-roam --since '1 day ago' -o cat -g '^(david|local)\.[a-z-]+: task='
journalctl --user -u pi-roam --since '7 days ago' -o cat -g '^david\.next-prompt: task='
```

A line like `david.next-prompt: task=suggest outcome=ready ms=830` measures the worker operation, not just network latency. `ready` means a suggestion was produced, not that it was accepted. `none` means an empty response or a decline; `filtered` means a suggestion was rejected locally. A title `setup_timeout` precedes generation (for example, waiting for the default name in a manually named session).

Use only fixed task and outcome labels and integer elapsed milliseconds. Never include prompts, responses, URLs, paths, identifiers, credentials or raw exceptions. Keep routine polling, history replay and per-token work quiet. Page errors use Pi Roam's built-in reporting under **Plugins**. Other Pi Roam stderr messages can contain diagnostic details; review before sharing.

## Maintaining the plugins

1. Run `pi-roam paths` to check the plugin directories. This one is `~/.config/pi/plugins/`. An instance-specific plugin under `~/.config/pi/server/<name>/plugins/` takes precedence over one with the same ID here.
2. Edit the relevant folder in place. See its README for tests and build steps. For Catppuccin, regenerate `frappe.css` with `node generate.mjs` in `catppuccin/` instead of editing the generated file.
3. Run `pi-roam plugin check .` in the plugin’s folder for a quick static check. For the whole suite, run `modules/agents/pi-roam/check-plugins.sh` from the repository root. It builds the flake’s Pi Roam package, Defuddle and Playwright Core, then checks manifests, type-checks and runs Node tests in a temporary copy. No per-plugin `npm install` is needed. Set `PI_ROAM_BROWSER_TESTS=1` to also run Chromium against disposable servers (defaults to `google-chrome`; override with `CHROMIUM_BIN`). The [Chrome extension test](browser/README.md) also needs unpacked extension files and unbranded Chromium.
4. Review all pending changes in **Plugins**. **Apply** (or `pi-roam apply`) loads every pending change for that instance, not just the plugin you edited. Check its status and test the affected feature afterward.

Use the Plugins page to disable an individual plugin without deleting its files. The list of separately registered sources can be empty even when all of these plugins are loaded.
