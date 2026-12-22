# Sidebar Chevron

A web-only Pi Roam plugin. Workspace icons stay on the left. Hover a row or
focus it with the keyboard to reveal its expand/collapse button after **⋯**.
The arrow stays visible on devices without hover. Session rows are unchanged.

This stylesheet leaves the original button, link, menu and event handlers in
place. It needs Coding, not a particular theme or icon provider. With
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
the icon and name stationary; the menu and arrow should be separate targets.
Check Tab and Enter, rename, a session disclosure and the touch drawer.
