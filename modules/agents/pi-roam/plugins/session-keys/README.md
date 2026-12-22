# Session Keys

In the Coding app, **Ctrl+Tab** moves down the session list and **Ctrl+Shift+Tab** moves up. The shortcuts wrap around, include pinned sessions, and skip projects, archived rows, and folded or unloaded sessions. Without a selected session they start at the first or last session.

Browsers may keep Ctrl+Tab for browser tabs. **Ctrl+Alt+Down** and **Ctrl+Alt+Up** work as alternatives. Both commands are also in the command menu and can be rebound in Keyboard shortcuts under Next session and Previous session.

## New and archive

This Pi’s `keybindings.json` binds **Ctrl+N** to **New session** (`pi.coding.new-session`) and **Ctrl+Shift+S** to **Archive current session immediately** (`david.sessionkeys.archive-current`). The latter skips the command menu’s confirmation and only works in a session you can archive. Use **Restore session…** to bring it back. A browser may reserve Ctrl+N for a new window.

## Copy a session mention

Choose **⋯ → Copy** on a session (including a pinned one). Paste with **Ctrl+V** in a composer on this Pi at the same origin. Pi gets its normal clickable `@` chip, keyed by session ID; plain-text paste gives `@` and the title. No conversation contents or permissions are copied. Alternatively drag a session row into a composer.
