# Catppuccin Frappé

A web-only Pi Roam theme built from the NixOS Pi CLI palette. It applies to **Dark** and **System** on dark devices. **Light** is unchanged. Disable the plugin to restore the stock UI. It uses local Inter and JetBrains Mono fonts, with Pi's fonts as fallback. No server or worker facets, settings writes or font downloads.

## Layout

- The desktop sidebar keeps Pi's own links, menus, project folds and manually chosen width. The shortcut follows the current key binding. Archive sits above the footer. Its desktop count reads the same archive list as the fold and appears only when the list is complete.
- A green **✓ Done** replaces the unread dot on finished threads. At very narrow widths only the check remains. Pi removes it when the final answer is on screen. For a first answer with no read mark yet, `session-rows.tsx` checks the visible rows’ session summaries, including pinned sessions. It never writes read marks or opens conversations. Inbox stays separate.
- On desktop, hover or keyboard focus reveals the Archive checkmark next to the thread menu when Move is allowed. It uses Pi’s archive operation, never Delete. Restore from the Archive fold.
- A single Chat tab shows the project and session. With more tabs the normal tab strip returns. The header Invite button opens Pi's existing Share sheet; presence and access details stay in the dock.
- On English desktops with a mouse, a successful run with elapsed time gets a compact label. Hover or focus to see its breakdown, or open its Steps. Each run remains separate because it has its own Steps target. Live activity, errors and touch screens keep the native summaries.
- The compact meter opens context and cache details, and the price opens the cost breakdown. A narrow pane wraps the toolbar instead of shrinking touch controls.

## Editing

`frappe.css` is generated. Edit `chat.css` (base layout), `rail.css`, `activity.css`, `composer.css` or `polish.css`, run `node generate.mjs`, then Apply in Plugins. Pass a path as the first argument to use another copy of `frappe.json`. The theme doesn't read NixOS files at runtime.

`web.tsx` follows the page and theme, rendering the breadcrumb and Invite shortcut into the existing tab bar. `rail.tsx` reads sidebar metadata. The styling relies on Pi's data attributes rather than build-specific class names. After a Pi update, check single and split tabs, Share, session switching, the archive fold, usage popovers, phone width and Light mode.

## Performance checks

Keep the highlight rule on the root (`&::selection`) and split-pane styles local to their layout. Avoid a page-wide `:has()` with descendant rules on the coding app. In Chrome, a keystroke can otherwise trigger style work across the entire rail. Keep the sidebar attached to the drawn app during navigation. `watch.ts` scopes observers to a live region and detects replacement; only active rows need an Archive button.

For A/B tests, reload between versions and hold thread count, viewport, drafts and tab state constant. Measure input to the next animation frame separately from switching to a mounted editor; those are not full paint or model latencies.

Both workarounds still helped on Pi Roam 1.11 and Chrome 159. In a dark desktop test with 82 sessions, disabling only `compactRail` raised median style recalculation after reopening the sidebar from 3.6 to 45.8 ms per keystroke. Disabling only `steadyPanes` raised it from 142 to 161 ms per switch between short and long chats. Compare deltas in DevTools’ `RecalcStyleDuration`, not absolute timings across machines.

In desktop solo Chat the header reserves the width of Invite and its gap while Pi checks presence. Only the current session’s native Share button can activate the shortcut. In this layout the header observes the ancestor paths of the tab and dock and the dock action line, not editor mutations or incoming transcript rows. The fallback handles returning from other tabs. Check the `data-pane-body` sibling and `data-main-foot` structure after upgrades.

Test again after collapsing and reopening the sidebar. Chromium can keep invalidating styles for the entire app on each input after that action. In dark desktop Coding only, `compact.ts` recognizes the three compact-sidebar rules by selector shape, shared CSS module prefix and the band property. It temporarily replaces only their title-row condition in the browser's CSSOM with an equivalent attribute mirrored from the layout. No stylesheet files on disk are changed. It restores the selectors when unmounted, skips unknown layouts and leaves other browsers alone. After a Pi or Chromium update, retest the collapse case and remove the workaround when no longer needed.

The composer uses a dedicated subgrid track for extra controls rather than testing the whole input for a matching toolbar. Check the dock at a narrow width, with a multiline draft and with extra controls or errors. Sidebar shortcuts and counts are scoped to the rail, and its Archive hover and focus events are delegated.

In desktop solo Chat, reserve the dock overlap on the conversation container itself and mark the specific Share chip whose proxy is mounted. This avoids restyling the message list on presence and Invite updates. Check real participants, subagents, elevated permissions, multiple tabs, and the position of +. In Chromium, `steadyPanes` makes Pi’s pane-child drag reset independent of the title-row attribute while the theme is active; a tab still opts into dragging itself. The selector is guarded by the original declarations and restored on cleanup. Check desktop title dragging and text selection after upgrades. Archive shortcuts subscribe to the Move grant, name and ID, not each new snapshot of every sibling.
