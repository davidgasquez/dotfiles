# Project Icons

In Coding, click the project name to open it, or the chevron on the right to fold it. The icon stays beside the name. **⋯ → Change icon…** lets you pick an emoji, enter one symbol, or **Choose file…** for an SVG or PNG up to 2 MB. Select **Automatic** to clear an override and check again.

- Chosen icons stay in Pi Roam’s per-person browser storage by workspace ID, even after a project rename. Prior emoji choices are preserved. Files are decoded as images, not inserted as markup; the browser saves only a transparent 64×64 PNG thumbnail. PNG input is limited to 16 megapixels.
- Automatic checks the local project root, `public/`, then `assets/` for `favicon`, `icon` or `logo` as SVG or PNG. This is a bounded, best-effort lookup with the reader’s Pi Files access, not a recursive scan. No paths from repo config or external URLs. Results are cached only for this page. No remote project folders are scanned. No files are written.
- With no logo, every project gets colored initials derived from the project name.
- The sidebar, row sheet, Work on button, project picker, phone project title and Catppuccin session breadcrumb use the same renderer. The picker only exposes labels, so it matches unambiguous project names present in the rail. Integrations use Pi’s data attributes; recheck them on Coding or theme upgrades.

Inspired by [T3 Code’s project headers](https://github.com/pingdotgg/t3code/blob/d1e5dbfbf2/apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx). Run `node --test test/*.test.ts` (Node 24+) and `pi-roam plugin check .` here. Requires Pi Roam 1.10 with Coding enabled.
