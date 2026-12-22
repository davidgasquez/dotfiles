# Next Prompt

A single optional follow-up in the empty Pi Roam composer. Press **Tab** or **Right Arrow**
or tap the hint button to insert an editable draft. Typing hides the hint. Clear your
unsent draft to see the same hint again, without another model request. **Escape**,
accepting the hint or sending a message dismisses it for that reply.
Tab retains its normal behavior without a visible suggestion. Shift+Tab is unchanged.
Enter alone never accepts. The hint is drawn using the native placeholder.

Finishing a task doesn't rule out a suggestion. The model looks for a specific
next step, refinement, verification or follow-up question tied to your goal.
If it declines, there is no generic fallback or second request.

## Model and usage

Open **Plugins → Next Prompt → Prediction settings** while the plugin is enabled.
By default **Use conversation model** is on and **Thinking** is Low. Turn the switch
off to pick a different model and provider. The switch is only saved after a model
is picked. Turn it back on to follow the conversation again. Changes save for your
account across devices and apply to future predictions, not the chat itself.

A dedicated provider receives the excerpts described below. Your selection is used
only in sessions allowed to use that provider. If unavailable, predictions are skipped,
not redirected to another account. Thinking is a ceiling: the highest supported level
at or below your choice is used. If no such level exists (e.g. Off for a model that
always reasons), there is no prediction. Non-reasoning models run without thinking.

Each eligible reply can incur **one additional model request**. The plugin requests
512 output tokens, no retries and a ten-second timeout; provider-specific limits may
differ. The model can return NONE. Failures are silent. No prediction history or usage
log is stored by this plugin. A discarded or cancelled request may still be billed.

- New successful main replies to a person can trigger a prediction **even if no page
  is open**. Only the last person who wrote in that run, with Send permission, can see
  or dismiss it. In-run agent updates do not replace the human author and are not
  forwarded. A standalone agent run never borrows a person from a previous run.
  The composer must be empty to show the suggestion.
- A separate tool-free request with up to four recent text excerpts. Up to 800 UTF-16
  units per user message, 1,800 for the last answer and 600 for an older one.
  Excludes hidden reasoning, tool results, images, sender blocks, chat digests and
  expanded mentions. Typed text and visible answers may themselves contain sensitive data.
- An open composer with a draft can decline during a short grace period. No draft text
  is sent. A ready suggestion stays available behind a draft. A new run or changing
  chat models clears it. Tab visibility and navigation do not cancel or trigger requests.
- Workers can still stop when idle. Pi's server keeps a memory-only copy of the latest
  ready suggestion per session (up to 256 sessions). A fresh worker restores it only
  for the same main conversation, latest answer, author and chat model, while idle.
  Reopening a chat never runs the model. There is no disk history, no backfill for
  earlier chats and no recovery of the cache after a server restart.
- For diagnosis, the composer's hidden [data-next-state] marker reports idle, pending,
  ready, none (no usable suggestion), error or timeout without logging user text.

## Setup and tests

Pi Roam discovers this folder at `~/.config/pi/plugins/next-prompt/`. No separate installation is needed. Toggle **Next Prompt** in Plugins. After editing, review pending changes and choose **Apply**. See the [plugin directory guide](../README.md).

For development use Node 26.15+ and Pi Roam 1.10. Run `npm install --ignore-scripts`,
`npm run check` and `npm test`. For the isolated browser test:

    PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN="$(command -v google-chrome)" npm test

Pi Roam 1.10 has no plugin-detail slot: a portal inserts the settings above the facts
on this plugin's own page. Chat models not preloaded by the session require the
versioned worker-definitions contract in selected-model.ts. Recheck that integration
when upgrading Pi Roam.

Optional: set TEST_THEME and TEST_FAST to the Catppuccin and Fast Sessions plugin
directories respectively. Tests use
a temporary server, a disposable browser context and a scripted provider; no keys.
