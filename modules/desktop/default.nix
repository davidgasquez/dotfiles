{
  inputs,
  pkgs,
  ...
}:

let
  session = "${pkgs.uwsm}/bin/uwsm start hyprland.desktop";
in
{
  imports = [
    ./boot.nix
    ./music.nix
    ./update.nix
  ];

  boot.kernelModules = [
    "tcp_bbr"
    "sch_fq"
  ];
  boot.kernel.sysctl = {
    "net.core.default_qdisc" = "fq";
    "net.ipv4.tcp_congestion_control" = "bbr";
    "net.core.rmem_default" = 1048576;
    "net.core.wmem_default" = 1048576;
    "net.core.rmem_max" = 67108864;
    "net.core.wmem_max" = 67108864;
    "net.ipv4.tcp_rmem" = "4096 131072 67108864";
    "net.ipv4.tcp_wmem" = "4096 131072 67108864";
    "net.core.netdev_max_backlog" = 16384;
    "net.ipv4.tcp_mtu_probing" = 1;
    "vm.dirty_background_bytes" = 67108864;
    "vm.dirty_bytes" = 268435456;
  };

  networking.networkmanager = {
    enable = true;
    wifi.powersave = false;
  };
  systemd.services.NetworkManager-wait-online.enable = false;
  services.resolved.enable = true;
  services.fwupd.enable = true;
  hardware.bluetooth.enable = true;
  console.keyMap = "es";
  users.users.david.extraGroups = [
    "networkmanager"
    "gamemode"
  ];
  programs.nix-ld.enable = true;
  programs.gdk-pixbuf.modulePackages = [ pkgs.librsvg ];

  nixpkgs.config.allowUnfreePackages = [
    "discord"
    "discord-unwrapped"
    "google-chrome"
    "obsidian"
    "spotify"
    "slack"
    "steam"
    "steam-unwrapped"
  ];

  home-manager.sharedModules = [ inputs.catppuccin.homeModules.catppuccin ];
  home-manager.users.david.imports = [
    ./home.nix
    ./session.nix
    ./appearance.nix
    ./waybar.nix
    ./applications.nix
    ./obsidian.nix
    ./zed.nix
    ./codex-desktop.nix
    ./dictation.nix
  ];

  programs.chromium = {
    enable = true;
    extensions = [
      "olhelnoplefjdmncknfphenjclimckaf"
      "clngdbkpkpeebahjckkjfobafhncgmne" # Stylus, with a manual backup in stylus.json
      "ddkjiahejlhfcafbddmgiahcphecmpfh"
      "ghmbeldphafepmbegfdlkpapadhbakde"
    ];
    extraOptsRecommended = {
      SearchSuggestEnabled = false;
      BookmarkBarEnabled = true;
      SpellCheckServiceEnabled = false;
      RegisteredProtocolHandlers = [
        {
          protocol = "mailto";
          url = "https://mail.google.com/mail/?extsrc=mailto&url=%s";
          default = true;
        }
      ];
    };
    extraOpts = {
      AIModeSettings = 1;
      SearchContentSharingSettings = 1;
      PromotionsEnabled = false;
      BrowserLabsEnabled = false;
      BackgroundModeEnabled = true;
      PasswordManagerEnabled = false;
      "3rdparty".extensions.ddkjiahejlhfcafbddmgiahcphecmpfh = {
        defaultFiltering = "complete";
        rulesets = [
          "-*"
          "+default"
          "+adguard-spyware-url"
          "+annoyances-cookies"
          "+annoyances-overlays"
          "+annoyances-notifications"
          "+annoyances-others"
          "+spa-0"
        ];
      };
    };
  };

  programs.steam = {
    enable = true;
    extraPackages = [ pkgs.gamescope ];
  };
  programs.gamescope.enable = true;
  programs.gamemode.enable = true;

  environment.sessionVariables.GTK_IM_MODULE = "simple";

  programs.thunar = {
    enable = true;
    plugins = [ pkgs.thunar-archive-plugin ];
  };
  systemd.user.services.thunar = {
    wantedBy = [ "graphical-session.target" ];
    after = [ "graphical-session.target" ];
    serviceConfig.Slice = "app-graphical.slice";
    enableDefaultPath = false;
    restartIfChanged = false;
  };
  services.gvfs.enable = true;
  services.tumbler.enable = true;
  services.blueman.enable = true;
  programs.nm-applet.enable = true;

  fonts = {
    packages = with pkgs; [
      jetbrains-mono
      nerd-fonts.symbols-only
      noto-fonts
      inter
    ];
    fontconfig.defaultFonts = {
      monospace = [
        "JetBrains Mono"
        "Symbols Nerd Font Mono"
      ];
      sansSerif = [
        "Inter"
        "Noto Sans"
      ];
      serif = [ "Noto Serif" ];
    };
  };

  security.polkit.enablePkexecWrapper = true;
  services.speechd.enable = false;
  services.gnome.at-spi2-core.enable = true;
  services.gnome.gnome-keyring.enable = true;
  xdg.portal.config.hyprland = {
    default = [
      "hyprland"
      "gtk"
    ];
    "org.freedesktop.impl.portal.Secret" = [ "gnome-keyring" ];
  };
  systemd.user.services.xdg-desktop-portal-hyprland = {
    partOf = [ "xdg-desktop-portal.service" ];
    enableDefaultPath = false;
  };

  programs.hyprland = {
    enable = true;
    withUWSM = true;
  };
  security.pam.services.hyprlock = { };
  programs.gpu-screen-recorder.enable = true;
  systemd.user.services.wayland-wm-app-daemon = {
    wantedBy = [ "graphical-session.target" ];
    enableDefaultPath = false;
  };
  systemd.user.slices.app.sliceConfig = {
    ManagedOOMMemoryPressure = "kill";
    ManagedOOMMemoryPressureLimit = "80%";
    ManagedOOMSwap = "kill";
  };

  services.greetd = {
    enable = true;
    useTextGreeter = true;
    settings = {
      initial_session = {
        command = "${pkgs.systemd}/bin/systemd-cat --identifier=uwsm ${session}";
        user = "david";
      };
      default_session.command = "${pkgs.greetd}/bin/agreety --cmd '${session}'";
    };
  };
}
