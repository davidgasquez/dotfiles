# Repository Guidance

This is my malleable and personal OS. A shared NixOS flake that configures `helix` and `zephyr` (`x86_64-linux`, desktops) and `tau` (Raspberry Pi 5, `aarch64-linux`, services). Each machine checks out this repository at `/etc/nixos`.

## Principles

- Keep the running system in sync when making changes
- Prefer simple, fast, composable, beautiful and malleable software
- Avoid adding unrequested Markdown files
- Evolve the `os` CLI with routine system tasks and improve it when a workflow is cumbersome
  - Outside `os`, use `--no-link` for builds and `sudo -n nixos-rebuild` for direct rebuilds. Keep `sudo` in scripts.
- When configuring unfamiliar or fast-changing options, check upstream documentation or module definitions so syntax and defaults are current
- This codebase is yours
  - Make [agents a first class user of everything you do](https://www.superlogical.com/vision)
    - Everything can be scripted
    - Servers documents its own API
    - Provide relevant context by default
    - Be driven by software while remaining visible and controllable by people
    - Design around minimalism and composability (self documenting plugins, open protocols, ...)
  - What it's for and how it's built are your call, and you'll keep building on it so keep it clean and organized in the best way that works for you (context, simplicity, progressive disclosure, ...)

## Commits and Pull Requests

Format changed Nix files with `nix fmt -- <files>` before committing. Use `<gitmoji> <short description>` for both commit subjects and PR titles. Use one actual emoji, an imperative verb, and no trailing period or `feat:`/`fix:` prefixes.

Examples:

- `🔧 Enable automatic garbage collection on tau`
- `🐛 Fix Hyprlock authentication failure text color`
- `📝 Document commit and pull request style`

Keep PR descriptions to 1–3 sentences explaining the change and its reason. Add related issue links and brief validation or deployment notes when useful. Avoid repeating the title, listing changed files, boilerplate sections (Tests, How To Verify, ...), and filler.
