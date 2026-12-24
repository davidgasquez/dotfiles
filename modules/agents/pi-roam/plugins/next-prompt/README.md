# Background Tasks

**Your settings → Background Tasks** selects one model and thinking level for both tasks. Existing Next Prompt choices carry over. The default is **Use conversation model** with **Low** thinking. Switching that off lets you pick a dedicated account and model without changing chat. Choices follow your account across devices.

Each task makes at most one extra, potentially billable request per trigger. Neither has tools, retries generation or changes the chat history. If the selected model is unavailable in this session, the task skips rather than switching accounts. Antigravity ACP requires a live chat turn and cannot run these tasks. Thinking is adjusted to the model’s supported levels, including mandatory thinking when Off isn't available.

## Auto Title

On the first main request in a new session, send up to 1,200 UTF-16 units of the opening prompt’s typed text to the selected provider. No expanded mentions, files, images or chat digests. Replace only Pi’s automatic first-message name, checking it again just before renaming. Renaming is not atomic. A timeout, failed request or invalid title leaves the name alone. No backfill on restart. The request has a 20-second timeout.

## Next Prompt

After a successful main reply, the empty composer can suggest one editable follow-up. Press **Tab**, **Right Arrow** or tap the hint to insert it. **Enter** never accepts. Typing hides the hint; clearing an unsent draft restores it without another request. **Escape**, accepting or sending dismisses it for that reply. There is no generic fallback.

- Predictions run even without an open page. An open composer with a draft can decline during a short grace period. No draft text is sent. Only the last human author of the run with Send permission can see or dismiss the suggestion. Agent updates do not replace that author; standalone agent runs do not borrow one.
- The provider receives up to four excerpts: 800 UTF-16 units per user message, 1,800 for the latest answer and 600 for an older answer. No tool results, private reasoning, images, sender blocks, chat digests or expanded mentions. Visible text may itself be sensitive. The request has a ten-second timeout.
- A new run or changing chat models clears a suggestion. Navigation and tab visibility do not. Pi keeps the latest ready suggestion in memory for up to 256 sessions. An idle worker can stop; its replacement restores only a matching conversation, answer, author and model. Reopening never triggers a request. No disk history or recovery after a server restart.

## Maintenance

The folder, `david.next-prompt` ID and settings route stay stable for existing installations. `worker.ts` schedules the two tasks independently. `selected-model.ts` resolves the author's account (recheck Roam 1.11’s worker-definitions contract on upgrades); `complete.ts` handles a single bounded request. Prompts and output validation live in `title.ts` and `predict.ts`.

Run `PI_ROAM_BROWSER_TESTS=1 modules/agents/pi-roam/check-plugins.sh` from the repository root. Tests use disposable servers and scripted models, including desktop and phone layouts with Catppuccin and Fast Sessions.
