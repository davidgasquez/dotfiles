# Duplicate Session

In Coding, open **⋯ → Duplicate** on an idle session. Pi opens a private **Copy of …** alongside the original. The action is for Pi owners with Read access to the conversation. Share the new session separately if needed.

The copy has the main conversation’s committed history and model context, including earlier turns, tool results and compaction boundaries. It keeps the model, compaction settings, opening view or app, and working folder, **not a copy of the files**. If the original works nowhere, so does the copy. Pi Roam may create an empty scratch folder during setup; the plugin detaches it before copying history. Sending a message in one chat does not change the other chat. No prompts or tools run during duplication.

Subagents, other branches, queued work, drafts, session-local things, permissions and usage totals stay behind. The copy’s session cost starts at zero, but Pi can still show the last answer’s cost from the copied history. Links in the copied transcript still point to the original resources. Histories over 64 MiB are refused before creating a session.
