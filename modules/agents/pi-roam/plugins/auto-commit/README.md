# Auto-commit

In the Coding sidebar, hover over a thread and click the Git branch icon beside **⋯**, or choose **⋯ → Commit** on desktop or mobile. This works on pinned threads too. You don’t have to open the thread first. All triggers immediately request a review, commit and push without a confirmation dialog.

For the current session, you can also use **Ctrl+Shift+G**, select **Auto-commit** in the command menu, or send `/commit` alone in the main composer. Auto-commit requires an idle session, a working folder and permission to send messages.

This sends a visible request to the session’s main agent without changing your draft. Only that agent can spawn a subagent. It asks one to review and commit the staged changes, or just this session’s changes if nothing is staged, then push only that new commit to the current branch’s configured upstream.

If there’s no remote upstream, its tip doesn’t match the new commit’s parent, or the push fails, the commit stays local. The agent reports the commit and push outcome or explains why it stopped. These are instructions to the agents, not enforced Git restrictions; review the result in chat.
