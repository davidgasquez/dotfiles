import { ERROR_MAX, ERRORS_MAX, type ErrorReport } from "@earendil-works/pi-roam/v1/html-widgets";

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

type Preview = {
  resize(height: number): void;
  reload(): void;
  report(errors: ErrorReport[]): void;
};

// The bridge can listen before subresources load. Attach once, falling back
// to load, and never inject into a second navigation of the single-use URL.
export function connectPreview(frame: HTMLIFrameElement, measure: string, preview: Preview) {
  let loaded = false;
  let expired = false;
  const sent = new Set<string>();
  const errors: ErrorReport[] = [];
  let flush: ReturnType<typeof setTimeout> | undefined;
  const timeout = setTimeout(expire, 15000);
  function expire() {
    if (expired) return;
    expired = true;
    clearTimeout(timeout);
    preview.reload();
  }
  function attach() {
    if (expired || frames.has(frame)) return;
    frame.contentWindow?.postMessage({
      channel: "pi.html-widgets", kind: "run", id: "inline-preview", code: installTheme + measure,
    }, "*");
    frames.add(frame);
    (themes ??= observeTheme()).send(frame);
  }
  function load() {
    if (loaded) return expire();
    loaded = true;
    attach();
  }
  function receive({source, data}: MessageEvent) {
    if (expired || !source || source !== frame.contentWindow) return;
    if (data?.channel === "david.inline-widgets.height" && Number.isFinite(data.height)) {
      clearTimeout(timeout);
      preview.resize(data.height);
    }
    if (data?.channel !== "pi.html-widgets") return;
    if (data.kind === "ready") attach();
    if (data.kind !== "error" || typeof data.text !== "string" || !data.text || sent.size >= ERRORS_MAX) return;
    const text = data.text.slice(0, ERROR_MAX);
    if (sent.has(text)) return;
    sent.add(text);
    const kind = data.source === "blocked" || data.source === "console" ? data.source : "uncaught";
    errors.push({kind, text});
    flush ??= setTimeout(() => {
      flush = undefined;
      preview.report(errors.splice(0));
    }, 100);
  }
  window.addEventListener("message", receive);
  frame.addEventListener("load", load);
  return () => {
    clearTimeout(timeout);
    clearTimeout(flush);
    window.removeEventListener("message", receive);
    frame.removeEventListener("load", load);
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

// Measure in document coordinates, never relative to the scrolled viewport.
export const measure = `
  if (!document.body) await new Promise(resolve => addEventListener("DOMContentLoaded", resolve, {once:true}));
  let previousHeight;
  const report = () => {
    const body = document.body;
    const rect = body.getBoundingClientRect();
    // A viewport-sized body plus browser margins would otherwise grow
    // the frame by another two margins every time we resize it.
    const css = getComputedStyle(body);
    const bottom = rect.bottom + window.scrollY + (parseFloat(css.marginBottom) || 0);
    const viewportSized = Math.abs(parseFloat(css.height) - innerHeight) < 1;
    const height = viewportSized ? innerHeight : Math.ceil(bottom);
    if (height === previousHeight) return;
    previousHeight = height;
    parent.postMessage({channel: "david.inline-widgets.height", height}, "*");
  };
  new ResizeObserver(report).observe(document.body);
  report();
`;
