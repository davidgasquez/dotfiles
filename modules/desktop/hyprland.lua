hl.monitor({
  output   = "",
  mode     = "highrr",
  position = "auto",
  scale    = 1,
})

hl.config({
  general = {
    gaps_in  = 6,
    gaps_out = 12,
    border_size = 2,
    col = {
      active_border   = "rgb(ca9ee6)",
      inactive_border = "rgb(737994)",
    },
    resize_on_border = true,
  },

  decoration = {
    rounding = 8,
    shadow = { enabled = false },
    blur = { enabled = false },
  },

  binds = { scroll_event_delay = 50 },

  dwindle = {
    preserve_split = true,
    force_split = 2,
  },

  misc = {
    disable_hyprland_logo = true,
    disable_splash_rendering = true,
    background_color = "rgb(232634)",
    font_family = "Inter",
    mouse_move_enables_dpms = true,
    key_press_enables_dpms = true,
  },

  input = {
    kb_layout = "es",
    numlock_by_default = true,
    repeat_delay = 225,
    repeat_rate = 35,
  },
})

local tiled_single = "w[tv1]s[false]"
local maximized = "f[1]s[false]"

hl.workspace_rule({ workspace = tiled_single, gaps_out = 0, gaps_in = 0 })
hl.workspace_rule({ workspace = maximized, gaps_out = 0, gaps_in = 0 })

hl.window_rule({
  name = "smart-gaps-single-tiled",
  match = { workspace = tiled_single, float = false },
  border_size = 0,
  rounding = 0,
})

hl.window_rule({
  name = "smart-gaps-maximized",
  match = { workspace = maximized, float = false },
  border_size = 0,
  rounding = 0,
})

hl.animation({ leaf = "global", enabled = true, speed = 1, bezier = "default" })
hl.animation({ leaf = "workspaces", enabled = false })
hl.animation({ leaf = "border", enabled = false })

hl.gesture({
  fingers = 3,
  direction = "horizontal",
  action = "workspace",
})

local mainMod = "Super"

local function bind(keys, description, dispatcher, options)
  options = options or {}
  options.description = description
  hl.bind(keys, dispatcher, options)
end

bind(
  mainMod .. " + RETURN",
  "Open terminal (Ghostty)",
  hl.dsp.exec_cmd([[@gapplication@ action com.mitchellh.ghostty new-window-command @ghosttyNewWindowArgs@]])
)

-- Hyprland appends * to tags assigned by window rules.
function show_parked_app(workspace, launch)
  local window = hl.get_windows({ tag = "park-" .. workspace .. "*", mapped = true })[1]
  if window then
    hl.dispatch(hl.dsp.window.move({ window = window, workspace = hl.get_active_workspace(), follow = false }))
    hl.dispatch(hl.dsp.focus({ window = window }))
  elseif launch then
    hl.dispatch(hl.dsp.exec_cmd(launch))
  else
    error("No window for " .. workspace)
  end
end

local function parked_app(workspace, app)
  hl.window_rule({
    name = workspace .. "-park",
    match = app.match,
    tag = "+park-" .. workspace,
    workspace = "special:" .. workspace .. " silent",
    no_initial_focus = true,
  })
  bind(mainMod .. " + SHIFT + " .. app.key, "Open " .. app.name, function()
    show_parked_app(workspace, app.launch)
  end)
end

parked_app("grok", {
  name = "Grok Bot", key = "G", launch = "uwsm-app -- grok-bot.desktop",
  match = { initial_class = "^grok-bot$", initial_title = "^Grok Bot$" },
})
parked_app("todoist", {
  name = "Todoist", key = "T", launch = "uwsm-app -- todoist.desktop",
  match = { initial_class = "^chrome-app[.]todoist[.]com__.*$" },
})

-- The main window maps as “T3 Code (Nightly)” at startup, but can remap
-- as “project / thread” from the tray. Thread pop-outs use neither title.
local function t3_main_window(pid)
  for _, w in ipairs(hl.get_windows({ class = "com.t3tools.T3Code" })) do
    local title = w.initial_title
    if (not pid or w.pid == pid)
        and (title == "T3 Code" or title:match("^T3 Code %(%a+%)$") or title:find(" / ", 1, true)) then
      return w
    end
  end
end

-- Check and close in the same dispatch so a shortcut always wins over login.
local t3_opened = false
function hide_t3_at_login(pid)
  if t3_opened then return end
  local window = assert(t3_main_window(pid), "T3 Code window not ready")
  if not window.floating then hl.dispatch(hl.dsp.window.close({ window = window })) end
end

function show_t3(new_thread)
  t3_opened = true
  local window = t3_main_window()
  if not window then return false end
  local workspace = hl.get_active_workspace()
  if window.workspace ~= workspace then
    hl.dispatch(hl.dsp.window.move({ window = window, workspace = workspace, follow = false }))
  end
  hl.dispatch(hl.dsp.focus({ window = window }))
  if new_thread and window.active then
    -- Targeting a window restores stale keyboard focus after a tray wake.
    -- Send both states now; send_shortcut would run this bind again on release.
    for _, state in ipairs({ "down", "up" }) do
      hl.dispatch(hl.dsp.send_key_state({ mods = "CTRL ALT", key = "N", state = state }))
    end
  end
  return true
end

local function open_t3(new_thread)
  if not show_t3(new_thread) then
    hl.dispatch(hl.dsp.exec_cmd(new_thread and "t3code-show --new-thread" or "t3code-show"))
  end
end

bind(mainMod .. " + SHIFT + A", "Open T3 Code", function() open_t3(false) end)
bind(mainMod .. " + SHIFT + I", "New T3 Code thread without a project", function() open_t3(true) end)

bind(mainMod .. " + SHIFT + Q", "Close window or hide a parked app", function()
  local window = hl.get_active_window()
  if not window then return end
  for _, tag in ipairs(window.tags) do
    local workspace = tag:match("^park%-(.+)%*$")
    if workspace then
      hl.dispatch(hl.dsp.window.move({ window = window, workspace = "special:" .. workspace, follow = false }))
      return
    end
  end
  hl.dispatch(hl.dsp.window.close())
end)

-- Start each submap's Waybar hint with its shortcut so the finder can show the full sequence.
local powerKey = mainMod .. "+M"
local powerSubmap = powerKey .. " · L bloquear · S suspender · Q salir · R reiniciar · P apagar"
bind(powerKey, "Open power menu", hl.dsp.submap(powerSubmap))
bind(mainMod .. " + SHIFT + L", "Open power menu", hl.dsp.submap(powerSubmap))
hl.define_submap(powerSubmap, "reset", function()
  bind("L", "Lock session", hl.dsp.exec_cmd("loginctl lock-session"))
  bind("S", "Suspend", hl.dsp.exec_cmd("systemctl suspend"))
  bind("Q", "Log out", hl.dsp.exec_cmd("uwsm stop"))
  bind("R", "Reboot", hl.dsp.exec_cmd("systemctl reboot"))
  bind("P", "Power off", hl.dsp.exec_cmd("systemctl poweroff"))
  bind("catchall", "Cancel power menu", hl.dsp.submap("reset"))
end)
bind(mainMod .. " + SHIFT + X", "Open file manager (Thunar)", hl.dsp.exec_cmd([[busctl --user call org.xfce.FileManager /org/xfce/FileManager org.xfce.FileManager DisplayFolder sss "$PWD" '' '']]))
bind(mainMod .. " + V", "Toggle floating window", hl.dsp.window.float({ action = "toggle" }))
bind(mainMod .. " + F", "Toggle fullscreen", hl.dsp.window.fullscreen({ mode = "fullscreen" }))
-- Start menus directly; only the selected applications need UWSM scopes.
bind(mainMod .. " + K", "Search keyboard shortcuts", hl.dsp.exec_cmd("shortcuts"))
bind(mainMod .. " + BACKSPACE", "Launch application (Fuzzel)", hl.dsp.exec_cmd("fuzzel"))
bind(mainMod .. " + SHIFT + BACKSPACE", "Open project in Zed or T3 Code", hl.dsp.exec_cmd("open-project"))
bind(mainMod .. " + SHIFT + D", "Open NixOS project in Zed", hl.dsp.exec_cmd([[@appScope@ zeditor --new -- "$HOME/projects/nixos"]]))
bind(mainMod .. " + SHIFT + B", "Open browser (Chrome)", hl.dsp.exec_cmd("@appScope@ google-chrome-stable --new-window"))
bind(mainMod .. " + SHIFT + M", "Open personal vault in Obsidian", hl.dsp.exec_cmd("@appScope@ obsidian 'obsidian://open?vault=personal'"))
bind(mainMod .. " + SHIFT + H", "Open handbook vault in Obsidian", hl.dsp.exec_cmd("@appScope@ obsidian 'obsidian://open?vault=handbook'"))
bind(mainMod .. " + SHIFT + W", "Open or focus WhatsApp", function()
  local window = hl.get_window("class:^chrome-web[.]whatsapp[.]com__-.*$")
  if window then
    hl.dispatch(hl.dsp.focus({ window = window }))
  else
    hl.dispatch(hl.dsp.exec_cmd("uwsm-app -- whatsapp.desktop"))
  end
end)
bind(mainMod .. " + CTRL + V", "Open clipboard history", hl.dsp.exec_cmd("clipboard-history"))
bind(mainMod .. " + CTRL + SHIFT + V", "Delete a clipboard history entry", hl.dsp.exec_cmd("clipboard-history --delete"))
bind(mainMod .. " + P", "Toggle pseudotiling", hl.dsp.window.pseudo())
bind(mainMod .. " + J", "Toggle split direction", hl.dsp.layout("togglesplit"))

bind("PRINT", "Screenshot a monitor", hl.dsp.exec_cmd("hyprshot -m output"))
bind("SHIFT + PRINT", "Screenshot a region", hl.dsp.exec_cmd("hyprshot -m region"))
bind("CTRL + PRINT", "Screenshot a window", hl.dsp.exec_cmd("hyprshot -m window"))
bind("ALT + PRINT", "Start or stop screen recording", hl.dsp.exec_cmd("screen-record"))
bind(mainMod .. " + SHIFT + P", "Screenshot a region", hl.dsp.exec_cmd("hyprshot -m region"))

for _, direction in ipairs({ "left", "right", "up", "down" }) do
  bind(mainMod .. " + " .. direction, "Move focus " .. direction, hl.dsp.focus({ direction = direction }))
  bind(mainMod .. " + SHIFT + " .. direction, "Move window " .. direction, hl.dsp.window.move({ direction = direction }))
end

for i = 1, 10 do
  local key = "code:" .. tostring(i + 9)
  bind(mainMod .. " + " .. key, "Switch to workspace " .. i, hl.dsp.focus({ workspace = i }))
  bind(mainMod .. " + SHIFT + " .. key, "Send window to workspace " .. i, hl.dsp.window.move({ workspace = i, follow = false }))
end

bind(mainMod .. " + S", "Toggle scratchpad", hl.dsp.workspace.toggle_special("magic"))
bind(mainMod .. " + SHIFT + S", "Move window to scratchpad", hl.dsp.window.move({ workspace = "special:magic" }))

bind(mainMod .. " + mouse_down", "Next workspace", hl.dsp.focus({ workspace = "e+1" }))
bind(mainMod .. " + mouse_up", "Previous workspace", hl.dsp.focus({ workspace = "e-1" }))

bind(mainMod .. " + mouse:272", "Drag window", hl.dsp.window.drag(), { mouse = true })
bind(mainMod .. " + mouse:273", "Resize window by dragging", hl.dsp.window.resize(), { mouse = true })

local resizeKey = mainMod .. "+R"
local resizeSubmap = resizeKey .. " · Redimensionar · ← ↓ ↑ → · Esc salir"
bind(resizeKey, "Enter resize mode", hl.dsp.submap(resizeSubmap))
hl.define_submap(resizeSubmap, function()
  local function resize(arrow, letter, description, x, y)
    for _, key in ipairs({ arrow, letter }) do
      bind(key, description, hl.dsp.window.resize({ x = x, y = y, relative = true }), { repeating = true })
    end
  end

  resize("LEFT", "H", "Decrease window width", -40, 0)
  resize("RIGHT", "L", "Increase window width", 40, 0)
  resize("UP", "K", "Decrease window height", 0, -40)
  resize("DOWN", "J", "Increase window height", 0, 40)
  bind("ESCAPE", "Exit resize mode", hl.dsp.submap("reset"))
  bind("RETURN", "Exit resize mode", hl.dsp.submap("reset"))
end)

bind("XF86AudioRaiseVolume", "Raise volume", hl.dsp.exec_cmd("wpctl set-volume -l 1 @DEFAULT_AUDIO_SINK@ 2%+"), { locked = true, repeating = true })
bind("XF86AudioLowerVolume", "Lower volume", hl.dsp.exec_cmd("wpctl set-volume @DEFAULT_AUDIO_SINK@ 2%-"), { locked = true, repeating = true })
bind("XF86AudioMute", "Toggle speaker mute", hl.dsp.exec_cmd("wpctl set-mute @DEFAULT_AUDIO_SINK@ toggle"), { locked = true })
bind("XF86AudioMicMute", "Toggle microphone mute", hl.dsp.exec_cmd("wpctl set-mute @DEFAULT_AUDIO_SOURCE@ toggle"), { locked = true })
bind("ALT + code:90", "Toggle Discord mute", hl.dsp.global("discord:discord-toggle-mute"))
bind("XF86MonBrightnessUp", "Raise screen brightness", hl.dsp.exec_cmd("brightnessctl -q -c backlight -n2 set 5%+"), { locked = true, repeating = true })
bind("XF86MonBrightnessDown", "Lower screen brightness", hl.dsp.exec_cmd("brightnessctl -q -c backlight -n2 set 5%-"), { locked = true, repeating = true })

bind("XF86AudioNext", "Next track", hl.dsp.exec_cmd("playerctl next"), { locked = true })
bind("XF86AudioPause", "Play or pause media", hl.dsp.exec_cmd("playerctl play-pause"), { locked = true })
bind("XF86AudioPlay", "Play or pause media", hl.dsp.exec_cmd("playerctl play-pause"), { locked = true })
bind("XF86AudioPrev", "Previous track", hl.dsp.exec_cmd("playerctl previous"), { locked = true })

hl.window_rule({
  name = "spotify-workspace",
  match = { class = "spotify" },
  workspace = "10 silent",
})

hl.window_rule({
  name = "tile-chrome-picture-in-picture",
  match = { class = "^$", title = "^Picture in picture$" },
  tile = true,
  no_max_size = true,
})

hl.window_rule({
  name  = "suppress-maximize-events",
  match = { class = ".*" },
  suppress_event = "maximize",
})

hl.window_rule({
  name  = "fix-xwayland-drags",
  match = {
    class      = "^$",
    title      = "^$",
    xwayland   = true,
    float      = true,
    fullscreen = false,
    pin        = false,
  },
  no_focus = true,
})
