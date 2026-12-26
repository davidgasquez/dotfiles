# Repository Guidance

This shared NixOS flake configures `helix` and `zephyr` (`x86_64-linux`, desktops) and `tau` (Raspberry Pi 5, `aarch64-linux`, services). Each machine checks out this repository at `/etc/nixos`.

## Principles

- Keep the running system in sync when making changes
- Start local diagnostics as the session user with `os-doctor`. Read the text and coverage even on exits 1–3. Use `os-doctor ID...` for evidence, `os-doctor list` for checks and fields, and `os-doctor share` instead of posting local reports. For browser or provider issues, verify the actual integration; installed binaries alone do not prove access.
- Avoid adding unrequested Markdown files
- Make missing tools available autonomously with `nix run` or `nix shell`
  - If unavailable in Nix, use the official runner with a Nix-provided runtime or a temporary build environment
  - Avoid permanent installation or system configuration changes unless requested
- Use `--no-link` with `nix build` and `nixos-rebuild` build to avoid creating `result` in this directory
- For normal local rebuilds, use `os-update build` or `os-update switch` as `david`. They combine `origin/main` with local edits; raw `--flake .` can roll back deployed updates. Include new config files with `git add -N -- <files>`.
- For direct rebuild operations, use `sudo -n nixos-rebuild`
  - `david` can run this command without a password
  - For other privileged operations, explain the exact action and use inline `pkexec` with an absolute executable path
  - Keep `sudo` on the scripts
- When configuring unfamiliar or fast-changing options, check upstream documentation or module definitions so syntax and defaults are current
- This codebase is yours. What it's for and how it's built are your call, and you'll keep building on it so keep it clean and organized in the best way that works for you (context, simplicity, progressive disclosure, ...)

## Commits and Pull Requests

Format changed Nix files with `nix fmt -- <files>` before committing. Use `<gitmoji> <short description>` for both commit subjects and PR titles. Use one actual emoji, an imperative verb, and no trailing period or `feat:`/`fix:` prefixes.

Examples:

- `🔧 Enable automatic garbage collection on tau`
- `🐛 Fix Hyprlock authentication failure text color`
- `📝 Document commit and pull request style`

Keep PR descriptions to 1–3 sentences explaining the change and its reason. Add related issue links and brief validation or deployment notes when useful. Avoid repeating the title, listing changed files, boilerplate sections (Tests, How To Verify, ...), and filler.
