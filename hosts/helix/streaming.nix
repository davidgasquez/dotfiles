{
  config,
  lib,
  pkgs,
  ...
}:

let
  hyprctl = lib.getExe' pkgs.hyprland "hyprctl";
  removeOutput = "${hyprctl} output remove STREAM";
  steam = "${pkgs.util-linux}/bin/setsid ${lib.getExe config.programs.steam.package}";
  lan = "enp36s0";
in
{
  home-manager.users.david = {
    programs.waybar.settings.mainBar.output = [
      "!STREAM"
      "*"
    ];
    wayland.windowManager.hyprland.extraConfig = lib.mkAfter ''
      hl.monitor({ output = "STREAM", mode = "1920x1080@60", position = "auto-right", scale = 1 })
      hl.workspace_rule({ workspace = "name:stream", monitor = "STREAM", default = true })

      local function is_big_picture(w)
        return w.class == "steam" and w.title:match("^Steam Big Picture")
      end

      -- Big Picture can reuse a Steam window or set its title after opening.
      local function route_steam(w)
        if not is_big_picture(w) and not w.class:match("^steam_app_%d+$") then return end
        local stream = hl.get_monitor("STREAM")
        if stream and w.monitor ~= stream then
          hl.dispatch(hl.dsp.window.move({ window = w, monitor = stream }))
        end
      end
      hl.on("window.open", route_steam)
      hl.on("window.title", route_steam)

      -- Sunshine falls back to the first display if its named output is missing.
      function focus_stream()
        local stream = assert(hl.get_monitor("STREAM"))
        assert(stream.enabled and stream.active_workspace)
        hl.dispatch(hl.dsp.focus({ monitor = stream }))
        assert(hl.get_active_monitor() == stream)
        for _, w in ipairs(hl.get_windows({ class = "steam", mapped = true })) do route_steam(w) end
      end

      -- Invoking Steam to close Big Picture can relaunch it and block output removal.
      function close_stream_big_picture()
        local stream = hl.get_monitor("STREAM")
        if not stream then return end
        for _, w in ipairs(hl.get_windows({ monitor = stream, mapped = true })) do
          if is_big_picture(w) then hl.dispatch(hl.dsp.window.close({ window = w })) end
        end
      end
    '';
  };

  services.sunshine = {
    enable = true;
    # Older Unity games need a known USB pad. libvirtualhid normally exposes
    # even the 360 as Bluetooth with four gaps in the button indices.
    package = pkgs.sunshine.overrideAttrs (old: {
      postPatch = old.postPatch + ''
        substituteInPlace third-party/libvirtualhid/src/platform/linux/uhid_backend.cpp \
          --replace-fail 'kind == xbox_360 || kind == xbox_one' 'kind == xbox_one' \
          --replace-fail 'const auto xbox_360 = profile.gamepad_kind == GamepadProfileKind::xbox_360;' "" \
          --replace-fail 'xbox_360 || xbox_one || xbox_series' 'uses_sparse_uinput_button_slots(profile.gamepad_kind)'
      '';
    });
    settings = {
      capture = "wlr";
      output_name = "STREAM";
      encoder = "vaapi";
      gamepad = "x360";
      origin_web_ui_allowed = "pc";
    };
    applications.apps = [
      {
        name = "Steam Big Picture";
        image-path = "steam.png";
        # Sunshine unwinds completed steps in reverse, including on launch failure.
        prep-cmd = [
          {
            do = "${hyprctl} output create headless STREAM";
            undo = removeOutput;
          }
          {
            do = "${hyprctl} eval focus_stream()";
            undo = "${hyprctl} eval close_stream_big_picture()";
          }
        ];
        detached = [ "${steam} steam://open/bigpicture" ];
      }
    ];
  };

  # Also clean up if Sunshine crashes before it can run the undo commands.
  systemd.user.services.sunshine.serviceConfig.ExecStopPost = "-${removeOutput}";

  # Advertise only the wired address and keep the management port off the LAN.
  services.avahi = {
    openFirewall = false;
    settings.server.allow-interfaces = [ lan ];
  };
  networking.firewall.extraCommands = ''
    iptables -w -A nixos-fw -i ${lan} -s 192.168.18.0/24 -p tcp -m multiport --dports 47984,47989,48010 -j nixos-fw-accept
    iptables -w -A nixos-fw -i ${lan} -s 192.168.18.0/24 -p udp -m multiport --dports 5353,47998:48000 -j nixos-fw-accept
  '';
}
