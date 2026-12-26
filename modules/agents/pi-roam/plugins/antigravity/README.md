# Antigravity

Sign in with `agy` in a terminal on **This device** and check `agy models`. Add **Antigravity** in Settings, then choose a model and thinking level in the standard Pi Roam composer. The owner must be the only person with access to this Pi.

Pi starts one official `agy acp --sandbox` process per turn. Antigravity runs the agent loop, manages login and resumes its own history. Pi records the session ID before sending and never retries a prompt or reconstructs history. Start a fresh conversation if the native session is missing or you switch folders or providers.

## Permissions and activity

Antigravity uses its own rules and **Auto** mode when available, otherwise **Default**. It can act without asking. For actions that need confirmation, review the warning and arguments in Pi’s request card and choose **Allow once** or **Deny**. Requests expire after five minutes. Pi won’t grant permanent permissions or answer interactive questions.

**Use trusted projects only.** Google’s terminal sandbox does not cover Pi tools. Stop cancels the turn and withdraws pending requests, but cannot undo completed actions. Losing access to the provider, working folder or single-owner Pi also interrupts the turn.

Expand **Antigravity** in the transcript for the first 64 tool steps and short edit previews. Check Changes for full diffs. The provider reports native token counts, including cache and reasoning, not estimated API prices. The context meter tracks occupancy rather than the sum of internal tool rounds. For account limits run `agy usage`.

## What reaches Antigravity

- Your new text and Pi’s bounded snapshots of mentioned local files and folders. A folder lists entries, not recursive contents. Images, remote files and other mention types aren’t supported.
- Current Pi instructions, enabled `AGENTS.md` files, skill listings and plugin guidance via `systemPrompt.append`. Changes take effect next turn and don’t erase earlier history.
- Enabled Pi tools through a temporary, authenticated loopback MCP server. Antigravity discovers their schemas lazily. Descriptions, arguments and results can enter its history. Each call goes through Pi’s validation, hooks and access checks. Disabling Code Mode hides the tools behind it. The bridge excludes the script runner, terminal tools and duplicate local read, write, edit and shell tools.

## Delegation

Give subagents self-contained text tasks without a reply schema. Each has its own native history, working folder and enabled tools. A fork doesn’t import the parent’s history. Waiting calls return an answer or MCP error; otherwise Pi delivers a labelled report to the existing conversation.

Each successful new message from the main conversation to another session allows that session one reply. The last 64 outstanding replies survive restarts. Acknowledging a report does not grant another reply. Unsolicited peer messages, plugin notifications and background model requests cannot start Antigravity turns.

Tested with `agy` 1.6.4. See Google’s [ACP documentation](https://antigravity.google/docs/cli/acp/), [FAQ](https://antigravity.google/docs/faq/) and [terms](https://antigravity.google/terms/).
