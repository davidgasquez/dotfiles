# Hyprland uses the XKB modifier mask and physical keycodes for some bindings.
def modifier($bit; $name):
  if (.modmask / $bit | floor % 2) == 1 then $name else empty end;

def key:
  if .catch_all then "Any other key"
  elif .keycode >= 10 and .keycode <= 19 then ((.keycode - 9) % 10 | tostring)
  elif .keycode == 90 then "Numpad 0"
  elif .keycode != 0 then "code:\(.keycode)"
  else
    {
      RETURN: "Enter", ESCAPE: "Esc", BACKSPACE: "Backspace", SPACE: "Space", PRINT: "Print",
      LEFT: "Left", RIGHT: "Right", UP: "Up", DOWN: "Down",
      "MOUSE:272": "Left click", "MOUSE:273": "Right click",
      MOUSE_UP: "Scroll up", MOUSE_DOWN: "Scroll down"
    }[.key | ascii_upcase] // .key
  end;

def chord:
  [modifier(64; "Super"), modifier(4; "Ctrl"), modifier(8; "Alt"), modifier(1; "Shift"), key]
  | join("+");

.[] | select(.has_description)
| (if .submap == "" then chord else (.submap | split(" · ")[0]) + " → " + chord end) as $keys
| [$keys, .description] | @tsv
