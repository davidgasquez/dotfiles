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

local mainMod = "SUPER"
local powerSubmap = "power · L bloquear · S suspender · Q salir · R reiniciar · P apagar"
local resizeSubmap = "Redimensionar · ← ↓ ↑ → · Esc salir"

hl.bind(
  mainMod .. " + RETURN",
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
  if app.key then
    hl.bind(mainMod .. " + SHIFT + " .. app.key, function()
      show_parked_app(workspace, app.launch)
    end, { description = "Open " .. app.name })
  end
end

parked_app("pi-roam", {
  match = { initial_class = "^chrome-127[.]0[.]0[.]1__-Default$", initial_title = "^127[.]0[.]0[.]1_/$" },
})
parked_app("grok", {
  name = "Grok Bot", key = "G", launch = "uwsm-app -- grok-bot.desktop",
  match = { initial_class = "^grok-bot$", initial_title = "^Grok Bot$" },
})
parked_app("todoist", {
  name = "Todoist", key = "T", launch = "uwsm-app -- todoist.desktop",
  match = { initial_class = "^chrome-app[.]todoist[.]com__.*$" },
})
function pi_roam_shortcut(key)
  local window = hl.get_active_window()
  if not window then error("Pi Roam isn't focused") end
  for _, tag in ipairs(window.tags) do
    if tag == "park-pi-roam*" then
      hl.dispatch(hl.dsp.send_shortcut({ mods = "CTRL ALT", key = key }))
      return
    end
  end
  error("Pi Roam isn't focused")
end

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

hl.bind(mainMod .. " + SHIFT + A", function() open_t3(false) end, { description = "Open T3 Code" })
hl.bind(mainMod .. " + SHIFT + I", function() open_t3(true) end, { description = "New T3 Code thread without a project" })

hl.bind(mainMod .. " + SHIFT + Q", function()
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
end, { description = "Close window or hide a parked app" })

hl.bind(mainMod .. " + M", hl.dsp.submap(powerSubmap))
hl.bind(mainMod .. " + SHIFT + L", hl.dsp.submap(powerSubmap))
hl.define_submap(powerSubmap, "reset", function()
  hl.bind("L", hl.dsp.exec_cmd("loginctl lock-session"), { description = "Lock session" })
  hl.bind("S", hl.dsp.exec_cmd("systemctl suspend"), { description = "Suspend" })
  hl.bind("Q", hl.dsp.exec_cmd("uwsm stop"), { description = "Log out" })
  hl.bind("R", hl.dsp.exec_cmd("systemctl reboot"), { description = "Reboot" })
  hl.bind("P", hl.dsp.exec_cmd("systemctl poweroff"), { description = "Power off" })
  hl.bind("catchall", hl.dsp.submap("reset"))
end)
hl.bind(mainMod .. " + SHIFT + X", hl.dsp.exec_cmd([[busctl --user call org.xfce.FileManager /org/xfce/FileManager org.xfce.FileManager DisplayFolder sss "$PWD" '' '']]))
hl.bind(mainMod .. " + V", hl.dsp.window.float({ action = "toggle" }))
hl.bind(mainMod .. " + F", hl.dsp.window.fullscreen({ mode = "fullscreen" }))
-- Start menus directly; only the selected applications need UWSM scopes.
hl.bind(mainMod .. " + BACKSPACE", hl.dsp.exec_cmd("fuzzel"))
hl.bind(mainMod .. " + SHIFT + BACKSPACE", hl.dsp.exec_cmd("open-project"), { description = "Open project" })
hl.bind(mainMod .. " + SHIFT + M", hl.dsp.exec_cmd([[uwsm-app -- md.obsidian.Obsidian.desktop 'obsidian://open?vault=personal']]), { description = "Open personal vault" })
hl.bind(mainMod .. " + SHIFT + D", hl.dsp.exec_cmd([[uwsm-app -- zeditor --new -- "$HOME/projects/nixos"]]), { description = "Open NixOS project" })
hl.bind(mainMod .. " + SHIFT + H", hl.dsp.exec_cmd([[uwsm-app -- md.obsidian.Obsidian.desktop 'obsidian://open?vault=handbook']]), { description = "Open handbook vault" })
hl.bind(mainMod .. " + SHIFT + B", hl.dsp.exec_cmd("uwsm-app -- google-chrome-stable --new-window"), { description = "Open browser" })
hl.bind(mainMod .. " + SHIFT + W", function()
  local window = hl.get_window("class:^chrome-web[.]whatsapp[.]com__-.*$")
  if window then
    hl.dispatch(hl.dsp.focus({ window = window }))
  else
    hl.dispatch(hl.dsp.exec_cmd("uwsm-app -- whatsapp.desktop"))
  end
end, { description = "Open or focus WhatsApp" })
hl.bind(mainMod .. " + CTRL + V", hl.dsp.exec_cmd("clipboard-history"))
hl.bind(mainMod .. " + CTRL + SHIFT + V", hl.dsp.exec_cmd("clipboard-history --delete"))
hl.bind(mainMod .. " + P", hl.dsp.window.pseudo())
hl.bind(mainMod .. " + J", hl.dsp.layout("togglesplit"))

hl.bind("PRINT", hl.dsp.exec_cmd("hyprshot -m output"))
hl.bind("SHIFT + PRINT", hl.dsp.exec_cmd("hyprshot -m region"))
hl.bind("CTRL + PRINT", hl.dsp.exec_cmd("hyprshot -m window"))
hl.bind("ALT + PRINT", hl.dsp.exec_cmd("uwsm-app -- screen-record"), { description = "Start or stop screen recording" })
hl.bind(mainMod .. " + SHIFT + P", hl.dsp.exec_cmd("hyprshot -m region"))

hl.bind(mainMod .. " + left",  hl.dsp.focus({ direction = "left" }))
hl.bind(mainMod .. " + right", hl.dsp.focus({ direction = "right" }))
hl.bind(mainMod .. " + up",    hl.dsp.focus({ direction = "up" }))
hl.bind(mainMod .. " + down",  hl.dsp.focus({ direction = "down" }))

hl.bind(mainMod .. " + SHIFT + left",  hl.dsp.window.move({ direction = "left" }))
hl.bind(mainMod .. " + SHIFT + right", hl.dsp.window.move({ direction = "right" }))
hl.bind(mainMod .. " + SHIFT + up",    hl.dsp.window.move({ direction = "up" }))
hl.bind(mainMod .. " + SHIFT + down",  hl.dsp.window.move({ direction = "down" }))

for i = 1, 10 do
  local key = "code:" .. tostring(i + 9)
  hl.bind(mainMod .. " + " .. key,             hl.dsp.focus({ workspace = i}))
  hl.bind(mainMod .. " + SHIFT + " .. key,     hl.dsp.window.move({ workspace = i, follow = false }))
end

hl.bind(mainMod .. " + S",         hl.dsp.workspace.toggle_special("magic"))
hl.bind(mainMod .. " + SHIFT + S", hl.dsp.window.move({ workspace = "special:magic" }))

hl.bind(mainMod .. " + mouse_down", hl.dsp.focus({ workspace = "e+1" }))
hl.bind(mainMod .. " + mouse_up",   hl.dsp.focus({ workspace = "e-1" }))

hl.bind(mainMod .. " + mouse:272", hl.dsp.window.drag(),   { mouse = true })
hl.bind(mainMod .. " + mouse:273", hl.dsp.window.resize(), { mouse = true })

hl.bind(mainMod .. " + R", hl.dsp.submap(resizeSubmap))
hl.define_submap(resizeSubmap, function()
  local steps = {
    RIGHT = { 40, 0 },
    LEFT = { -40, 0 },
    UP = { 0, -40 },
    DOWN = { 0, 40 },
    L = { 40, 0 },
    H = { -40, 0 },
    K = { 0, -40 },
    J = { 0, 40 },
  }

  for key, step in pairs(steps) do
    hl.bind(key, hl.dsp.window.resize({ x = step[1], y = step[2], relative = true }), { repeating = true })
  end

  hl.bind("ESCAPE", hl.dsp.submap("reset"))
  hl.bind("RETURN", hl.dsp.submap("reset"))
end)

hl.bind("XF86AudioRaiseVolume", hl.dsp.exec_cmd("wpctl set-volume -l 1 @DEFAULT_AUDIO_SINK@ 2%+"), { locked = true, repeating = true })
hl.bind("XF86AudioLowerVolume", hl.dsp.exec_cmd("wpctl set-volume @DEFAULT_AUDIO_SINK@ 2%-"),      { locked = true, repeating = true })
hl.bind("XF86AudioMute",        hl.dsp.exec_cmd("wpctl set-mute @DEFAULT_AUDIO_SINK@ toggle"),     { locked = true })
hl.bind("XF86AudioMicMute",     hl.dsp.exec_cmd("wpctl set-mute @DEFAULT_AUDIO_SOURCE@ toggle"),   { locked = true })
hl.bind("ALT + code:90", hl.dsp.global("discord:discord-toggle-mute"), { description = "Toggle Discord mute" })
hl.bind("XF86MonBrightnessUp",  hl.dsp.exec_cmd("brightnessctl -q -c backlight -n2 set 5%+"),      { locked = true, repeating = true })
hl.bind("XF86MonBrightnessDown",hl.dsp.exec_cmd("brightnessctl -q -c backlight -n2 set 5%-"),      { locked = true, repeating = true })

hl.bind("XF86AudioNext",  hl.dsp.exec_cmd("playerctl next"),       { locked = true })
hl.bind("XF86AudioPause", hl.dsp.exec_cmd("playerctl play-pause"), { locked = true })
hl.bind("XF86AudioPlay",  hl.dsp.exec_cmd("playerctl play-pause"), { locked = true })
hl.bind("XF86AudioPrev",  hl.dsp.exec_cmd("playerctl previous"),   { locked = true })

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
