# Project Icons

In Coding, click the project name to open it, or the chevron on the right to fold it. The icon stays beside the name. **⋯ → Change icon…** lets you pick an emoji, enter one symbol, or **Choose file…** for an SVG or PNG up to 2 MB. Select **Automatic** to clear an override and check again.

- Chosen icons sync across devices signed in as the same person on the same Pi. Choices are private and follow the project through renames. The browser decodes files as images, not markup, and sends only a transparent 64×64 PNG thumbnail. PNG input is limited to 16 megapixels.
- To import a previous browser-only icon, open Coding in the browser where you chose it and bring the project into view. The first imported icon wins. An older browser can’t overwrite a synced choice or undo **Automatic**.
- Automatic checks the local project root, `public/`, then `assets/` for `favicon`, `icon` or `logo` as SVG or PNG. This is a bounded, best-effort lookup with the reader’s Pi Files access, not a recursive scan. No paths from repo config or external URLs. Results are cached only for this page. No remote project folders are scanned. No files are written.
- With no logo, every project gets colored initials derived from the project name.
- The sidebar, row sheet, Work on button, project picker, phone project title and Catppuccin session breadcrumb use the same renderer. The picker only exposes labels, so it matches unambiguous project names present in the rail. Integrations use Pi’s data attributes; recheck them on Coding or theme upgrades.

Inspired by [T3 Code’s project headers](https://github.com/pingdotgg/t3code/blob/d1e5dbfbf2/apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx). Run `npm test` (Node 24+) and `pi-roam plugin check .` here. Set `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN` to run the desktop-to-phone test. Requires Pi Roam 1.10 with Coding enabled.
