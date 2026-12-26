# Voice

Choose **GPT-6.3 Astra** under **OpenAI Codex**. Add Codex once in Settings → + New → Model provider. The mic follows the model picker via `david.openai` and needs HTTPS or localhost.

Click the mic or press **Ctrl+Alt+M** to record. Tap **Send** while recording to stop and send the clip with any text in the draft. To preview first, tap **Stop** or press the shortcut again. **Escape** or × discards the recording. Recording stops and attaches without sending at 90 seconds or near 384 KiB. Remap **Toggle voice recording** in Pi Roam’s keyboard shortcuts.

Voice asks the browser to keep the screen awake only while recording. Locking the phone or switching apps no longer discards the clip: recording can continue in the background if the browser allows it. Some phones pause the microphone or suspend the page when locked. For uninterrupted audio, leave the page in front and the screen unlocked.

The clip stays in the draft and sent message. Anyone who can read the message can play it, even after a model switch. Only Astra on Codex receives the original audio as Responses `input_audio`, including on later requests while the clip is in context. Other connections receive a note instead. No transcription service or separate audio files.
