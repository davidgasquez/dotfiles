# Inline Widgets

Embed an interactive Pi HTML widget in the flow of an assistant answer. Create it in the current session, then put its exact ID and version on one line in a widget fence:

```widget
00000000-0000-0000-0000-000000000000@1
```

Use responsive, self-contained HTML with natural body height. Sliders and other local JavaScript work. No shared state, presence or messaging in the preview. The expand button opens the normal widget view. Viewers need read access. Only the pinned version is embedded. The standard Pi widget route and CSP apply, including support for HTTPS resources.

Pi Roam discovers this folder at `~/.config/pi/plugins/inline-widgets/`. No separate installation is needed. After editing, review pending changes and choose **Apply** on the Plugins page. See the [plugin directory guide](../README.md).

On Pi Roam 1.10 this uses AnswerFoot (so the preview appears after streaming finishes), Elanor’s Markdown parser, and React portals in existing code snippets. Only top-level widget fences are supported. Disabling the plugin restores ordinary code blocks. If a Pi update changes the relevant HTML attributes, the original code remains visible.

Previews wait until the snippet is within 420 CSS pixels of the visible transcript. Until then a placeholder reserves the default frame height; no frame URL is requested. Scrolling away from an already loaded widget does not unload it or reset its interactive state. URLs are never cached across mounts.

## Theme

Inline previews follow the viewer’s Pi Roam theme. The plugin sends the resolved palette, not the parent stylesheet, through the existing sandbox. It updates in place on appearance changes. Defaults for the document, links, basic form controls and `button.primary` use low specificity; explicit widget styling still wins. The separate widget pane does not use this preview bridge.

For new widgets use transparent backgrounds, inherited typography and these CSS properties (provide fallbacks for standalone use):

- `--pi-bg`, `--pi-surface`, `--pi-fill`, `--pi-border` — chat canvas, panel, controls and dividers
- `--pi-text`, `--pi-muted`, `--pi-font`, `--pi-link`, `--pi-scheme` — primary and secondary text, UI font stack, links and color scheme
- `--pi-accent`, `--pi-on-accent`, `--pi-good`, `--pi-warn`, `--pi-bad` — actions and statuses
- `--pi-chart-1` through `--pi-chart-10` — chart series in the active theme

Canvas: draw once using fallbacks, then listen for `window.addEventListener("pi-theme", draw)` and read each color via `getComputedStyle(document.documentElement).getPropertyValue("--pi-chart-1").trim()`. Use canvas globalAlpha for opacity; colors are not necessarily hex. The event fires after the iframe loads and when its theme changes.

The widget footer can reuse the parsed list of reference-shaped code fences on a quick return to the exact same answer. This is a bounded weak cache (48 session/answer keys); garbage collection, a changed answer or an eviction triggers normal parsing. It never caches DOM, authorization, frames or one-time URLs. The ordinary Pi Markdown renderer is untouched.
