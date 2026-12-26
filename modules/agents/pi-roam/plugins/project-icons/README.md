# Project Icons

In Coding, click the project name to open it, or the chevron on the right to fold it. The icon stays beside the name. **⋯ → Change icon…** lets you pick an emoji, enter one symbol, or **Choose file…** for an SVG or PNG up to 2 MB. Select **Automatic** to clear an override and check again.

- Chosen icons sync across devices signed in as the same person on the same Pi. Choices are private and follow the project through renames. The browser decodes files as images, not markup, and sends only a transparent 64×64 PNG thumbnail. PNG input is limited to 16 megapixels.
- Automatic uses the shared project icon first. Without one it checks the local project root, `public/`, then `assets/` for `favicon`, `icon` or `logo` as SVG or PNG. This is a bounded, best-effort lookup with the reader’s Pi Files access, not a recursive scan. No paths from repo config or external URLs. Results are cached only for this page. No remote project folders are scanned. No files are written.
- With no logo, every project gets colored initials derived from the project name.
- The sidebar, row sheet, Work on button, project picker, phone project title and Catppuccin session breadcrumb use the same renderer. The picker only exposes labels, so it matches unambiguous project names present in the rail. Integrations use Pi’s data attributes; recheck them on Coding or theme upgrades.

## Agent tool

`await tools.david__project_icons__set({ workspace, icon: "🎹" })` sets the shared default for everyone with project access. Use a Coding project's `workspace` from `pi__coding__project__make` or `pi__things__workspace__workspaces`. Requires Rename on that project. Personal choices always win. Use `null` to clear the shared icon; use Pi's `pi__things__workspace__rename` for names.

`icon` also accepts an SVG or PNG path on the conversation machine (relative to its working folder or absolute, regular file up to 2 MiB). Only a PNG thumbnail up to 64×64 is saved, not the path or source. SVG rendering uses Home Manager's `rsvg-convert` link in `$XDG_DATA_HOME/pi-roam/`; PNGs use Pi's image processor.

Inspired by [T3 Code’s project headers](https://github.com/pingdotgg/t3code/blob/d1e5dbfbf2/apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx). Run `modules/agents/pi-roam/check-plugins.sh` from the repository root to test against the flake’s Pi Roam package. Set `PI_ROAM_BROWSER_TESTS=1` to include the desktop-to-phone test. Requires Coding.
