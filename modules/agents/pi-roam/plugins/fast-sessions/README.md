# Fast Sessions

While an owner has Pi Roam open, keep every accessible, unarchived session's main conversation ready. The browser discovers sessions through `useRolePlaces(PI_WORKSPACE, {})`, independent of what is expanded or visible in the rail. The active view still opens normally; in the background the page prioritizes the selected chat, pins, then other sessions listed in the rail, followed by the remaining sessions with newest IDs first. The list is sampled once per warm-up batch. Starts are spaced by at least 55 ms, with one to three starts in flight depending on CPU count and feed readiness. A five-second deadline frees a stuck scheduling slot without cancelling its hold. There is no session count cap or idle expiry. Changes to the live list remove archived or inaccessible sessions and enqueue new or restored ones. A session's current main follows tree switches.

## What stays warm

- The location, workspace activity, feed and conversation choice. Each is held through Pi, under the signed-in viewer's permissions.
- The transcript plugin's **own** live conversation model. A separate plugin's `useHeld` by itself doesn't pin this page snapshot. `keep.tsx` uses the registered, keep-mounted Steps side part inside `PaneShown=false` and a detached document fragment. An unselected synthetic run key means there are no real steps to display. On Pi 1.10 that read-only part follows the very same model as the visible conversation. This technique depends on the native part continuing to share the model. After upgrades, check for `[data-transcript-loading]` on a first visit and after 35 seconds idle. If the part isn't offered, the lighter feed holds remain.
- No background session frame, editor, transcript list, presence hold, read marking, automatic sends or agent runs. The foreground still owns draft handling, focus, scroll, and navigation. The visible DOM is rebuilt on switch. Old history still pages in on scroll and media loads on demand. No saved copy of the conversation outside Pi.

## Cost and lifecycle

This intentionally keeps one worker per live session active. Memory and live updates grow with the number and size of sessions. Browser reloads, a discarded tab, plugin reloads, connection loss or a Pi restart can require warming again. Archiving, losing access or closing the page releases the extra holds; normal Pi reference linger and worker idle shutdown still apply. Disable Fast Sessions in Plugins to return to stock behavior. Other, non-owner accounts keep the previous three-recent-sessions policy.

Coding also prepares the destination on pointer hover (48 ms), keyboard focus (85 ms), and Session Keys clicks. Speculative hover/focus is limited to three distinct links per 30 seconds; touch and Save-Data skip that speculation. This does not limit the owner's always-on session set.

Run `node --test test/*.test.mjs` with Node 24 for policy tests. For browser tests use only a disposable Pi and profile: check a never-visited chat, a long chat, a return after normal linger, archiving/restoring, new sessions, and draft isolation. Only the visible editor and transcript should be in the document.
