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

GitHub Actions updates and checks `flake.lock` every six hours. Each host fast-forwards `main` from `origin/main` and rebuilds `/etc/nixos` with your tracked edits. If branches diverge or Git would overwrite an edit, the upgrade stops.

Hosts skip the switch when they already run the requested system. Helix and Zephyr check 90 seconds after boot and every six hours. If an upgrade fails, click the notification to diagnose it in T3 Code. Tau checks nightly at 03:00 and can reboot between 02:00 and 05:00.

See [Maintenance](AGENTS.md#maintenance) for logs and manual updates.

## 📜 License

MIT © David Gasquez
