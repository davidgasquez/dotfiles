# Sidebar Chevron

Projects with unarchived sessions or local drafts appear in the sidebar. Pinned sessions
count. Empty projects remain available in the new-session picker.

Drag a project name above or below a sibling to reorder it with its sessions.
Order is local to this browser and person. New projects appear last after a
custom sort. Dragging into chat still inserts a mention.

Hover a project row or focus it with the keyboard to reveal **+**, **⋯** and
the expand/collapse arrow. **+** opens the new-session composer with that
project selected. It appears only where you can create sessions. The controls
stay visible on devices without hover. Session rows are unchanged.

The web plugin puts **+** in the existing menu button group and leaves the
original controls in place. It needs no particular theme or icon provider. With
`david.project-icons` the logo already lives inside the link, so that row
needs no extra left inset. Disable **Sidebar Chevron** in Plugins to remove
these overrides; Project Icons still controls its own project layout.

## Upgrade check

Run `pi-roam plugin check .` here. After a Coding update check the selectors
against `plugins/coding/rail-row-view.tsx` (FoldLead), `rail-sections.tsx`
(place item), `rail-menu.tsx` (row children) and `rail.module.css` (spacing).
The layout assumes a direct row with a fold button containing icon and chevron
spans. If that structure changes, the selector deliberately stops matching.

Check a project with an emoji and a nested stock workspace. Hover should keep
the icon and name stationary. Check that **+** on a folded project opens the
composer for that project without toggling the fold or opening the menu.
Check Tab and Enter, rename, a session disclosure and the touch drawer.
