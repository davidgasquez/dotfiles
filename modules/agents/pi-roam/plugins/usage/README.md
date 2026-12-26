# Usage

In Coding, click the gauge beside Inbox at the bottom of the sidebar or phone drawer. You can also search for **Usage** in the command menu (Ctrl+K or Cmd+K). Only owners have access.

**History** shows local model usage for this Pi, grouped by model, provider, session or day. Tracking starts when the plugin first sees a session. Earlier consumption has no dates and isn't imported. Days follow the server's local calendar.

The top bar splits tokens into input, output, cache reads and cache writes. The bars under each group show its share of estimated spend, or its share of tokens if there are no prices.

Estimates cover model requests, including subagents and cache activity, for the selected dates. Even when grouped by session, they exclude tool charges. For a whole session’s recorded costs, including tools, open the cost figure below its composer.

Costs use Pi’s recorded estimates or, for unpriced Gemini and Claude turns, Pi’s bundled base API rates for exact model IDs. A dash means no estimate. These aren’t subscription charges.

**Limits** checks the separate accounts signed in to `codex` and `agy` on this device. The Codex CLI account may differ from Pi's OpenAI account. The sidebar preloads both accounts. Opening Limits shows the latest readings immediately and refreshes any older than five minutes in the background. The refresh buttons bypass the cache.
