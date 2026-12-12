{
  config,
  inputs,
  pkgs,
  ...
}:

{
  imports = [
    inputs.disko.nixosModules.disko
    ./hardware.nix
    ./disk-config.nix
    ../../modules/desktop
    ../../modules/agents
    ../../modules/agents/llama-cpp.nix
  ];

  networking.hostName = "zephyr";
  boot.loader.limine.style.interface.resolution = "2560x1600";

  programs.steam.package = pkgs.steam.override {
    extraEnv.STEAM_FORCE_DESKTOPUI_SCALING = "1.666667";
    extraProfile = ''
      unset MESA_VK_DEVICE_SELECT
    '';
  };

  programs.gamemode.enable = true;
  users.users.david.extraGroups = [ "gamemode" ];

  services.tlp.enable = false;
  services.asusd.asusdConfig.text = ''
    (
      charge_control_end_threshold: 80,
      base_charge_control_end_threshold: 80,
      disable_nvidia_powerd_on_battery: false,
      ac_command: "",
      bat_command: "",
      platform_profile_linked_epp: true,
      platform_profile_on_battery: Quiet,
      change_platform_profile_on_battery: true,
      platform_profile_on_ac: Balanced,
      change_platform_profile_on_ac: true,
      profile_quiet_epp: Power,
      profile_balanced_epp: BalancePerformance,
      profile_custom_epp: Performance,
      profile_performance_epp: Performance,
      ac_profile_tunings: {},
      dc_profile_tunings: {},
      armoury_settings: {},
    )
  '';
  services.asusd.animeConfig.text = ''
    (
      system: [],
      boot: [],
      wake: [],
      shutdown: [],
      display_enabled: true,
      display_brightness: Low,
      builtin_anims_enabled: false,
      off_when_unplugged: true,
      off_when_suspended: true,
      off_when_lid_closed: true,
      brightness_on_battery: Low,
      builtin_anims: (
        boot: GlitchConstruction,
        awake: BinaryBannerScroll,
        sleep: BannerSwipe,
        shutdown: GlitchOut,
      ),
    )
  '';
  systemd.services.asusd = {
    restartTriggers = [
      config.environment.etc."asusd/asusd.ron".source
      config.environment.etc."asusd/anime.ron".source
    ];
    serviceConfig.ExecStartPost = [
      "${config.services.asusd.package}/bin/asusctl anime pixel-image --path ${./anime-hexagon.png} --bright 1"
    ];
  };
  powerManagement.resumeCommands = ''
    ${pkgs.systemd}/bin/systemctl try-restart asusd.service
  '';

  systemd.services.keyboard-backlight = {
    description = "Turn on the keyboard backlight at boot";
    wantedBy = [ "multi-user.target" ];
    wants = [ "asusd.service" ];
    after = [
      "asusd.service"
      "systemd-backlight@leds:asus::kbd_backlight.service"
    ];
    before = [ "display-manager.service" ];
    unitConfig.ConditionPathExists = "/sys/class/leds/asus::kbd_backlight/brightness";
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${pkgs.brightnessctl}/bin/brightnessctl -q -d asus::kbd_backlight set 100%";
    };
  };

  services.upower = {
    enable = true;
    percentageCritical = 10;
    percentageAction = 5;
    criticalPowerAction = "PowerOff";
  };
  systemd.services.upower.restartTriggers = [
    config.environment.etc."UPower/UPower.conf".source
  ];
  services.fwupd.enable = true;
  systemd.services.nixos-upgrade.unitConfig.ConditionACPower = true;
  systemd.services.nix-gc.unitConfig.ConditionACPower = true;

  users.users.david.hashedPasswordFile = "/var/lib/secrets/david-password-hash";

  home-manager.users.david.imports = [ ./home.nix ];
  system.stateVersion = "26.05";
}
