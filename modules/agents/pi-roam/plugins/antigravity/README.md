# Antigravity

This provider connects the standard Roam composer to the official `agy acp` agent on This device. Sign in with `agy` in a terminal and check `agy models`, then add **Antigravity** in the project's Settings and select Gemini Neon in a new conversation. Single-owner installations only.

Antigravity receives your new text, runs its own tools in the conversation folder under your account, and keeps its history. Use only in trusted folders. Roam tool restrictions do not sandbox agy. Requests for permission support Allow once or Cancel. Stop cancels the turn.

## Instructions

Use Roam's **Instructions** in Settings at the session, project or global level, just as for other models. The plugin sends the current named prompt sections to Antigravity on each turn, including workspace instructions, enabled `AGENTS.md` files, skill listings and plugin guidance. Edits and removals take effect on the next turn, including in an existing session. They don't erase anything already sent to Google or remembered in the agent's history.

This uses the CLI's `systemPrompt.append` capability (tested with `agy` 1.6.2), not a message in the chat. Roam's tool and history guidance is adapted for MCP; sender and peer-agent instructions don't apply to these text-only turns. A CLI that doesn't advertise this capability receives no Roam prompt extension.

## Pi Roam tools

Ask e.g. “Which Pi Roam workspaces can you see?” Antigravity can discover tools with `tool_search` and invoke them with `tool_call`. The plugin automatically approves read-only `tool_search` requests for its own MCP server. Requests to run tools still go through the normal permission dialog. Tool descriptions, arguments and results can become part of the Antigravity conversation.

The plugin passes an authenticated, loopback-only MCP server to `agy` on new and resumed sessions. Its address and bearer are temporary; only the current prompt can call tools. No global MCP configuration is needed. Each call uses the conversation's enabled tools, normal Roam validation, hooks and access checks. Switching off Code Mode hides tools behind it. Model-only operations such as `handoff` and the Code Mode script runner are not exported. For Pi subagents, choose a provider that accepts background requests.

No copied login, model proxy, Pi inference loop, history import, auxiliary inference or remote agent host. Start a fresh conversation when changing folders or switching agents. Pi's token and cost counters do not measure Antigravity subscription usage.
