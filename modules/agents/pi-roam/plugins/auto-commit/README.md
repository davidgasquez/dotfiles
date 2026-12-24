# Auto-commit

In a Coding session, press the checkmark before the session name on mobile or before **+** on desktop, use **Ctrl+Shift+G**, select **Auto-commit** in the command menu, or send `/commit` alone in the main composer. Check the machine and folder before choosing **Commit and push**. The button requires a working folder and permission to send messages, and is disabled while Pi is working.

This sends a visible request to the session’s main agent without changing your draft. Only that agent can spawn a subagent. It asks one to review and commit the staged changes, or just this session’s changes if nothing is staged, then push only that new commit to the current branch’s configured upstream.

If there’s no remote upstream, its tip doesn’t match the new commit’s parent, or the push fails, the commit stays local. The agent reports the commit and push outcome or explains why it stopped. These are instructions to the agents, not enforced Git restrictions; review the result in chat.
