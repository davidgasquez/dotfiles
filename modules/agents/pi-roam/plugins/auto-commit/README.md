# Auto-commit

In a Coding session, press the checkmark before the session name on mobile or before **+** on desktop, use **Ctrl+Shift+G**, select **Auto-commit** in the command menu, or send `/commit` alone in the main composer. Check the folder before choosing **Commit locally**. The button requires a working folder and permission to send messages, and is disabled while Pi is working.

This sends a visible request to the session’s main agent without changing your draft. Only that agent can spawn a subagent. It asks one to review the staged changes, or just this session’s changes if nothing is staged, and report the commit or explain why it stopped. The request forbids pushing. These are instructions to the agents, not enforced Git restrictions; review the result in chat.
