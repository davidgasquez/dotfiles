// Only send resolved design tokens; no page content, stylesheets or URLs.
const colors = {
  bg: "background-canvas", surface: "background-surface", fill: "background-fill-secondary",
  border: "border-edge", text: "text-primary", muted: "text-secondary",
  accent: "background-fill-primary", "on-accent": "text-on-primary-fill",
  good: "text-positive", warn: "text-warning", bad: "text-negative", link: "text-link",
};

function palette() {
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const vars: Record<string, string> = {};
  const add = (name: string, token: string) => {
    const value = css.getPropertyValue("--semantic-color-" + token).trim();
    if (value && CSS.supports("color", value)) vars["--pi-" + name] = value;
  };
  for (const [name, token] of Object.entries(colors)) add(name, token);
  for (let i = 1; i <= 10; i++) add("chart-" + i, "background-fill-data-viz-" + i * 100);
  const font = css.getPropertyValue("--semantic-font-family-ui").trim();
  if (font && CSS.supports("font-family", font)) vars["--pi-font"] = font;
  vars["--pi-scheme"] = root.dataset.colorScheme === "dark" ||
    (!root.dataset.colorScheme && matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
  return vars;
}

// One observer for all loaded previews. A root style change (e.g. safe-area
// insets) needn't cause every canvas to redraw.
const frames = new Set<HTMLIFrameElement>();
let themes: ReturnType<typeof observeTheme> | undefined;

function observeTheme() {
  let vars = palette();
  const send = (frame: HTMLIFrameElement) => {
    frame.contentWindow?.postMessage({ channel: "david.inline-widgets.theme", vars }, "*");
  };
  const update = () => {
    const next = palette();
    if (JSON.stringify(vars) === JSON.stringify(next)) return;
    vars = next;
    frames.forEach(send);
  };
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributeFilter: ["data-color-scheme", "class", "style"] });
  observer.observe(document.head, { childList: true });
  const system = matchMedia("(prefers-color-scheme: dark)");
  system.addEventListener("change", update);
  return { send, stop() {
    observer.disconnect();
    system.removeEventListener("change", update);
  }};
}

// A widget URL is good for one load. A second load of the same iframe needs
// a new URL, not another injection into the spent address's response.
export function connectPreview(frame: HTMLIFrameElement, measure: string, reload: () => void) {
  function loaded() {
    if (frames.has(frame)) return reload();
    frame.contentWindow?.postMessage({
      channel: "pi.html-widgets", kind: "run", id: "inline-preview", code: installTheme + measure,
    }, "*");
    frames.add(frame);
    (themes ??= observeTheme()).send(frame);
  }
  frame.addEventListener("load", loaded);
  return () => {
    frame.removeEventListener("load", loaded);
    if (frames.delete(frame) && !frames.size) {
      themes?.stop();
      themes = undefined;
    }
  };
}

// Fixed code for the opaque-origin frame. Keep the token values in messages,
// never interpolate CSS or user content into executable code. Author CSS wins.
export const installTheme = `
  const defaults = document.createElement('style');
  defaults.textContent = [
    ':where(html) { color-scheme:var(--pi-scheme); background-color:var(--pi-bg); color:var(--pi-text); accent-color:var(--pi-accent); font:14px/1.45 var(--pi-font, system-ui); }',
    ':where(button,input,select,textarea) { font:inherit; color:inherit; }',
    ':where(button,select,textarea,input:not([type=range],[type=checkbox],[type=radio],[type=color])) { background-color:var(--pi-fill); border:1px solid var(--pi-border); border-radius:6px; }',
    ':where(button.primary) { color:var(--pi-on-accent); background-color:var(--pi-accent); }',
    ':where(a) { color:var(--pi-link); }',
    ':where(small) { color:var(--pi-muted); }'
  ].join('\\n');
  document.head.prepend(defaults);
  let keys = [];
  addEventListener("message", event => {
    if (event.source !== parent || event.data?.channel !== "david.inline-widgets.theme") return;
    const style = document.documentElement.style;
    const vars = event.data.vars;
    for (const key of keys) if (!(key in vars)) style.removeProperty(key);
    keys = Object.keys(vars);
    for (const key of keys) style.setProperty(key, vars[key]);
    window.dispatchEvent(new Event('pi-theme'));
  });
`;
