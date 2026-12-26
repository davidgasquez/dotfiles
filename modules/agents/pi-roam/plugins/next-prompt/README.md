# Background Tasks

**Your settings → Background Tasks** selects one model and thinking level for both tasks. Existing Next Prompt choices carry over. The default is **Use conversation model** with **Low** thinking. Switching that off lets you pick a dedicated account and model without changing chat. Choices follow your account across devices.

Each background request can be billable and counts toward session usage, even when the result isn't shown. Neither task uses tools or changes chat history. If the selected model is unavailable in this session, the task skips rather than switching accounts. Antigravity ACP requires a live chat turn and cannot run these tasks. Thinking is adjusted to the model’s supported levels, including mandatory thinking when Off isn't available.

## Auto Title

New sessions use the opening prompt's text. If there is no text beyond mentions (including Voice), use the first completed assistant reply instead. If the opening title request fails or produces an invalid title, try once more with that reply. A successful title needs no second request. Only replace Pi’s automatic first-message name; no automatic backfill on restart.

Right-click a session in the Coding sidebar and choose **Autorename** below **Rename** to run the same process on an existing session, even one you named yourself. This uses your Background Tasks settings and requires Send and Rename. The menu closes immediately. You can switch sessions while the page generates the title. Repeated clicks on the same session do not queue another request. The name is checked again before saving; a failure leaves it alone and shows a temporary notice. Renaming is not atomic.

Each title request sends up to 1,200 UTF-16 units of visible text and times out after 20 seconds. No audio, expanded mentions, files, images, tool results, private reasoning or chat digests.

## Next Prompt

After a successful main reply, the empty composer can suggest one editable follow-up. Press **Tab**, **Right Arrow** or tap the hint to insert it. **Enter** never accepts. Typing a matching prefix shows just the remaining text at the end of the draft. Accepting preserves what you typed, including capitalization. Other typing hides the hint; clearing an unsent draft restores it without another request. **Escape**, accepting or sending dismisses it for that reply. There is no generic fallback.

- Predictions run even without an open page. Simple sign-offs like “thanks!” skip prediction. An open composer with a draft can decline during a 300 ms grace period. No draft text is sent. Only the last human author of the run with Send permission can see or dismiss the suggestion. Agent updates do not replace that author; standalone agent runs do not borrow one.
- The provider receives up to four excerpts: 800 UTF-16 units per user message, 1,800 for the latest answer and 600 for an older answer. Long excerpts keep the beginning and end. No tool results, private reasoning, images, sender blocks, chat digests or expanded mentions. Visible text may itself be sensitive. The request has a ten-second timeout.
- A new run or changing chat models clears a suggestion. Navigation and tab visibility do not. Pi keeps the latest ready suggestion in memory for up to 256 sessions. An idle worker can stop; its replacement restores only a matching conversation, answer, author and model. Reopening never triggers a request. No disk history or recovery after a server restart.

## Maintenance

The folder, `david.next-prompt` ID and settings route stay stable for existing installations. `worker.ts` schedules the two tasks independently. `selected-model.ts` resolves the author's account (recheck `WorkerDefinitions` in Roam’s `plugins/providers/own.ts` on upgrades); `complete.ts` handles a single bounded request. Prompts and output validation live in `title.ts` and `predict.ts`.

Run `PI_ROAM_BROWSER_TESTS=1 modules/agents/pi-roam/check-plugins.sh` from the repository root. Tests use disposable servers and scripted models, including desktop and phone layouts with Catppuccin and Fast Sessions.
