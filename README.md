# Personal NixOS Configuration ❄️

The declarative home for my system and dotfiles, where they live in harmony, most of the time.

## 🔍 Overview

- **OS:** NixOS with Home Manager
- **WM:** [Hyprland](https://hyprland.org/)
- **Launcher:** [Fuzzel](https://codeberg.org/dnkl/fuzzel)
- **Terminal:** [Ghostty](https://ghostty.org/)
- **Theme:** [Catppuccin](https://github.com/catppuccin/catppuccin) (Frappé)
- **Shell:** `zsh` with [Starship](https://starship.rs/)
- **Coding:** Zed, T3 Code, Codex, Claude Code, and Pi

## 📦 Configuration

The repository lives at `/etc/nixos` on Helix, Zephyr, and Tau. Helix and Zephyr share the desktop modules, with hardware and laptop settings under `hosts/`.

- `flake.nix` / `flake.lock`: system definitions and pinned dependencies.
- `hosts/`: shared and machine-specific system and Home Manager settings.
- `home/`: shared Home Manager base.
- `modules/`: features pairing system and Home Manager config

Helix and Zephyr check for updates in the background 90 seconds after boot and every six hours, including on battery. You can keep working. They switch to the new generation and notify you if a kernel, module or initrd change needs a restart. Tau keeps its nightly maintenance window.

Run `os-update` to update now, or `os-update build` to build without switching. Use `os-update --help` for the other modes.

GitHub Actions refreshes and checks `flake.lock` every six hours. Each machine builds a temporary merge of `origin/main`, local commits and tracked edits on `main`. Use `git add -N -- <file>` for new configuration files. Keep plaintext secrets outside the checkout. Tracked edits can enter the world-readable Nix store before you commit.

Only a clean checkout can fast-forward. If both sides advance the same GitHub input without changing its source or dependencies, the newer timestamp wins in the temporary merge. Unresolved conflicts stop the update before activation.

Run `os-doctor` to check system health and see what to fix.

## 📜 License

MIT © David Gasquez
