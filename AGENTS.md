# Repository Guidance

This is my malleable and personal OS. A shared NixOS flake that configures `helix` and `zephyr` (`x86_64-linux`, desktops) and `tau` (Raspberry Pi 5, `aarch64-linux`, services). Each machine checks out this repository at `/etc/nixos`.

## Principles

- Keep the running system in sync when making changes
- Prefer simple, fast, composable, beautiful and malleable software
- Avoid adding unrequested Markdown files
- When configuring unfamiliar or fast-changing options, check upstream documentation or module definitions so syntax and defaults are current
- This codebase is yours
  - Make [agents a first class user of everything you do](https://www.superlogical.com/vision)
    - Everything can be scripted
    - Servers documents its own API
    - Provide relevant context by default
    - Be driven by software while remaining visible and controllable by people
    - Design around minimalism and composability (self documenting plugins, open protocols, ...)
  - What it's for and how it's built are your call, and you'll keep building on it so keep it clean and organized in the best way that works for you (context, simplicity, progressive disclosure, ...)

## Maintenance

- Start with `git status -sb` in `/etc/nixos` on the target host
- Keep secrets out of the checkout
  - Anyone can read the Nix store
- Find failures with `systemctl --failed`
  - Inspect a unit with `systemctl status UNIT` and `journalctl -b -u UNIT`
  - Add `--user` to each command for user services
- Check the last scheduled upgrade with `journalctl -u nixos-upgrade.service --invocation=0`
- CI refreshes `flake.lock` every six hours
  - On `main`, run `git fetch origin main` then `git merge --ff-only --no-autostash --no-overwrite-ignore origin/main`
  - If Git stops, inspect the conflict and preserve local edits
  - To refresh one input early, run `nix flake update INPUT` and review `git diff -- flake.lock`
- Include new files with `git add -N -- FILE`
- Use `--no-link` for builds
- Apply changes with `flock /etc/nixos sudo -n nixos-rebuild switch --flake .`

## Commits and Pull Requests

Format changed Nix files with `nix fmt -- <files>` before committing. Use `<gitmoji> <short description>` for both commit subjects and PR titles. Use one actual emoji, an imperative verb, and no trailing period or `feat:`/`fix:` prefixes.

Examples:

- `🔧 Enable automatic garbage collection on tau`
- `🐛 Fix Hyprlock authentication failure text color`
- `📝 Document commit and pull request style`

Keep PR descriptions to 1–3 sentences explaining the change and its reason. Add related issue links and brief validation or deployment notes when useful. Avoid repeating the title, listing changed files, boilerplate sections (Tests, How To Verify, ...), and filler.
