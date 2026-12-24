# Antigravity

This provider connects the standard Roam composer to the official `agy acp` agent on This device. Sign in with `agy` in a terminal and check `agy models`, then add **Antigravity** in the project's Settings and select Gemini Neon in a new conversation. Single-owner installations only.

Antigravity receives your new text and Roam’s text snapshots of mentioned local files and folders. A folder mention lists entries, not recursive file contents. Roam’s size limits and truncation notices apply. Remote and unavailable mentions, images and other mention types aren’t supported.

**Full access:** this plugin launches `agy acp --dangerously-skip-permissions` for both main conversations and subagents. File access, edits, commands and MCP calls are automatically approved under your account. Use only in trusted folders. Roam tool restrictions do not sandbox agy. Stop cancels that conversation’s turn; it cannot undo completed actions.

When reported by the CLI, activity shows retries and warns once per turn at 90% context usage. The plugin never automatically resends a prompt after an error.

## Instructions

Use Roam's **Instructions** in Settings at the session, project or global level, just as for other models. The plugin sends the current named prompt sections to Antigravity on each turn, including workspace instructions, enabled `AGENTS.md` files, skill listings and plugin guidance. Edits and removals take effect on the next turn, including in an existing session. They don't erase anything already sent to Google or remembered in the agent's history.

This uses the CLI's `systemPrompt.append` capability (tested with `agy` 1.6.2), not a message in the chat. Roam's tool, history and peer-agent guidance is adapted for MCP and Antigravity's labelled inputs; raw sender tags don't apply to these text-only turns. A CLI that doesn't advertise this capability receives no Roam prompt extension.

## Pi Roam tools

Ask e.g. “Which Pi Roam workspaces can you see?” Antigravity can discover tools with `tool_search` and invoke them with `tool_call`. Any remaining ACP tool permission requests are answered with `allow_once`, never a persistent grant. Tool descriptions, arguments and results can become part of the Antigravity conversation.

The plugin passes an authenticated, loopback-only MCP server to `agy` on new and resumed sessions. Its address and bearer are temporary; only the current prompt can call tools. No global MCP configuration is needed. Each call uses the conversation's enabled tools, normal Roam validation, hooks and access checks. Switching off Code Mode hides tools behind it. Model-only operations such as `handoff` and the Code Mode script runner are not exported.

## Subagents and peer sessions

The main agent can delegate self-contained text tasks to Neon. Each Pi subagent starts its own Antigravity history, uses its own working folder and enabled Pi tools, and resumes independently on follow-ups. A fork does not import the parent’s history into agy. Use plain text replies, not a structured `schema`.

A waiting call gets the answer or an MCP error. Otherwise Roam delivers a labelled report (answered, failed or stopped) back to the existing conversation.

When the main conversation delegates to another session with `pi__agent_to_agent__messages__send` (a new `"message"`, not a `"reply"`), the contacted session can report back once per successful send. The main conversation remembers the last 64 outstanding replies across worker restarts. Replying back to a peer during its reply turn does not grant another reply. Unsolicited messages from other sessions, extra replies, plugin notifications and background model requests cannot start or continue Antigravity turns.

No copied login, model proxy, Pi inference loop, history import, auxiliary inference or remote agent host. Start a fresh conversation when changing folders or switching agents.

## Cost and context

The composer shows **estimated API cost in USD**, not your Antigravity bill or remaining quota. Click the amount for the breakdown. Each conversation (including each subagent) has its own total, starting with turns recorded after this feature was enabled. `agy usage` shows actual account quota.

We use agy’s per-turn token counts, including internal tool rounds. Cache reads are separate from input; output already includes thinking. The context meter uses the last reported context size, not the sum of tool rounds. Rates are the standard [Gemini](https://ai.google.dev/gemini-api/docs/pricing) and [Claude](https://platform.claude.com/docs/en/about-claude/pricing) API prices, assuming five-minute Claude cache writes and the named base model for Gemini orchestrators. Unknown models or missing turn counts add no estimated cost.
