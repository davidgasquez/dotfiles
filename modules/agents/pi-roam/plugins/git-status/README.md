# Git Status

Project Icons provides the project row's end slot. Git Status fills it with green additions and red deletions for the project's whole working tree against HEAD (including staged and untracked changes). Clean folders have no badge. For binary or rename-only changes and partial reviews, the badge shows the file count instead of incomplete line totals. Counts share the Changes pane's limits for large untracked files.

Only people with Use of This device see local counts. The server reads the project's configured folder with Roam's Git backend, never a path sent by the browser. Visible rows refresh on focus and periodically: 8 seconds for the current project, one minute for others. Hidden pages pause polling.
