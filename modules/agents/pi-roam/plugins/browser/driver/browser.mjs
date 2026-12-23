import { randomUUID } from 'node:crypto';

export class DriverError extends Error {}

const timeout = 8_000;
const limit = 12_000;
const fields = 'input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=searchbox], [role=combobox], [role=spinbutton]';
const sensitive = 'input[type=password], [autocomplete*=password i], [autocomplete*=one-time-code i], [autocomplete*=cc- i], input[name*=otp i], input[name*=cvc i], input[name*=cardnumber i]';
const keys = new Set(['Enter', 'Tab', 'Shift+Tab', 'Escape', 'Space', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

function allowed(url) {
  const parsed = URL.parse(url);
  if (parsed?.href === 'about:blank') return parsed;
  if (parsed && ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password && parsed.port !== '8799') return parsed;
}

function check(url) {
  const parsed = allowed(url);
  if (!parsed) throw new DriverError('Use a regular HTTP(S) page or about:blank, not a private browser or Pi page.');
}

function clean(text) {
  return text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()
    .replace(/https?:\/\/[^\s]+/gi, url => allowed(url)?.origin ?? '[URL]')
    .replace(/\b(token|password|secret|api[_-]?key|authorization)\s*[:=]\s*\S+/gi, '$1=[hidden]')
    .replace(/[\w-]{32,}/g, '[hidden]');
}

// Contenteditable areas and some input types appear as generic nodes, not textboxes.
// Resolve them first: the final page snapshot must own Playwright's latest refs.
async function editors(page) {
  const refs = new Set();
  // Playwright may inline a nameless contenteditable's text into its parent.
  const inlined = new Set();
  for (const frame of page.frames()) {
    const areas = frame.locator('[contenteditable]:not([contenteditable=false]), input:is([type=date],[type=time],[type=datetime-local],[type=month],[type=week],[role])');
    for (const area of await areas.all()) {
      for (const node of await area.ariaSnapshotJSON({ mode: 'ai', timeout })) {
        if (node.ref) refs.add(node.ref);
        if (node.text) inlined.add(clean(node.text));
      }
    }
  }
  inlined.delete('');
  return { refs, inlined };
}

function* lines(nodes, editable, inlined) {
  for (const node of nodes) {
    if (typeof node === 'string') {
      const text = clean(node);
      if (!inlined?.has(text)) yield { text };
      continue;
    }
    const { role, ref } = node;
    const field = editable.has(ref) || /^(textbox|searchbox|combobox|spinbutton|slider)$/.test(role);
    const generic = role === 'text' || role === 'generic';
    const label = field && node.name === node.text ? '' : clean(node.name || '');
    const text = field ? '' : clean(node.text || '');
    if (inlined?.has(text) || inlined?.has(label)) continue;
    const flags = ['checked', 'disabled', 'selected', 'expanded', 'pressed', 'required'].filter(k => node[k]);
    if (!generic || field || label || text || node.cursor === 'pointer') {
      const description = [field && generic ? 'textbox' : generic ? '' : role, label, ...flags, text !== label && text];
      yield { ref, text: description.filter(Boolean).join(' '), url: node.url };
    }
    if (!field && node.children) yield* lines(node.children, editable, inlined);
  }
}

export function createDriver(context) {
  const pages = new WeakMap();
  // Playwright’s closeTabsOnDisconnect also closes personal tabs dragged into
  // the group. Track only our fresh tab, newPage results and their popups.
  const owned = new WeakSet();
  let creating;
  function own(page) {
    if (owned.has(page)) return;
    owned.add(page);
    page.on('popup', own);
  }
  const initial = context.pages();
  if (initial.length === 1 && initial[0].url() === 'about:blank') own(initial[0]);

  async function cleanup() {
    await creating?.catch(() => undefined);
    const tabs = context.pages().filter(page => owned.has(page) && !page.isClosed());
    const results = await Promise.allSettled(tabs.map(page => page.close()));
    return results.every(result => result.status === 'fulfilled');
  }

  function live(id) {
    const page = id && context.pages().find(p => pages.get(p)?.id === id);
    if (!page || page.isClosed()) throw new DriverError('Tab no longer shared. Refresh the tab list.');
    check(page.url());
    if (page.frames().some(f => URL.parse(f.url())?.port === '8799')) throw new DriverError('This tab contains a Pi frame.');
    return page;
  }

  async function tabs() {
    const rows = [];
    for (const page of context.pages()) {
      if (!allowed(page.url())) continue;
      if (!pages.has(page)) {
        const state = { id: randomUUID(), generation: 0 };
        pages.set(page, state);
        const invalidate = () => { state.view = undefined; state.generation++; };
        page.on('framenavigated', invalidate);
        page.on('framedetached', invalidate);
        page.on('close', invalidate);
      }
      const title = await page.title().catch(() => '');
      const url = allowed(page.url());
      if (url && context.pages().includes(page)) {
        rows.push({ page: pages.get(page).id, title: clean(title).slice(0, 160), url: url.origin === 'null' ? 'about:blank' : url.origin.slice(0, 320) });
      }
    }
    return rows;
  }

  async function inspect({ page: id, find = '', cursor = 0 }) {
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new DriverError('Use the cursor returned by inspect.');
    const page = live(id);
    const state = pages.get(page);
    const { generation } = state;
    state.view = undefined;
    const { refs: editable, inlined } = await editors(page);
    const tree = await page.ariaSnapshotJSON({ mode: 'ai', timeout });
    live(id);
    if (generation !== state.generation) throw new DriverError('Page changed. Inspect again.');
    const view = { snapshot: randomUUID(), refs: new Map(), editable };
    state.view = view;
    const needle = find.toLowerCase();
    let text = '', index = 0;
    for (const line of lines(tree, editable, inlined)) {
      if (!line.text.toLowerCase().includes(needle)) continue;
      const prefix = line.ref ? `[ref=${line.ref}] ` : '';
      const row = prefix + line.text + '\n';
      if (index + row.length > cursor) {
        const start = Math.max(0, cursor - index);
        if (!start && text && text.length + row.length > limit) return { snapshot: view.snapshot, text, next: index };
        const chunk = row.slice(start, start + limit - text.length);
        if (line.ref && !start) view.refs.set(line.ref, line);
        text += chunk;
        if (start + chunk.length < row.length) return { snapshot: view.snapshot, text, next: cursor + text.length };
      }
      index += row.length;
    }
    return { snapshot: view.snapshot, text };
  }

  async function act({ page: id, snapshot, action }) {
    const page = live(id);
    const state = pages.get(page);
    const view = state.view;
    if (!view || view.snapshot !== snapshot) throw new DriverError('Stale snapshot. Inspect this tab again.');
    const { kind, ref, url, key, value } = action;
    const targeted = ['click', 'hover', 'fill', 'select'].includes(kind) || (kind === 'press' && ref !== undefined);
    if (targeted && !view.refs.has(ref)) throw new DriverError('Unknown reference. Inspect the target again.');
    if (kind === 'press' && !keys.has(key)) throw new DriverError('Unsupported key. Use a navigation or editing key.');
    if (kind === 'navigate' || kind === 'new') check(url);
    if (targeted) {
      // A SPA can replace a control or change its destination without navigating.
      const before = view.refs.get(ref);
      const tree = await page.ariaSnapshotJSON({ mode: 'ai', timeout });
      const now = lines(tree, view.editable).find(line => line.ref === ref);
      live(id);
      if (state.view !== view || !now || now.text !== before.text || now.url !== before.url) {
        throw new DriverError('Control changed. Inspect the tab again.');
      }
      if (now.url && (kind === 'click' || kind === 'press')) check(URL.parse(now.url, page.url())?.href);
    }
    const target = targeted ? page.getByRef(ref) : undefined;
    state.view = undefined; // Never reuse a snapshot after a possibly successful action.
    const options = { timeout };
    const navigation = { timeout: 15_000, waitUntil: 'domcontentloaded' };
    switch (kind) {
      case 'new': {
        creating = context.newPage();
        const tab = await creating;
        creating = undefined;
        own(tab);
        live(id);
        await tab.goto(url, navigation);
        check(tab.url());
        break;
      }
      case 'navigate': await page.goto(url, navigation); break;
      case 'back': await page.goBack(navigation); break;
      case 'click': await target.click(options); break;
      case 'hover': await target.hover(options); break;
      case 'fill': await target.fill(value, options); break;
      case 'select': await target.selectOption(value, options); break;
      case 'press': if (target) await target.press(key, options); else await page.keyboard.press(key); break;
      case 'scroll': await page.mouse.wheel(0, action.dy); break;
      case 'wait': await page.getByText(action.text).first().waitFor({ state: 'visible', timeout }); break;
      default: throw new DriverError('Unsupported browser action.');
    }
    live(id);
  }

  async function screenshot({ page: id }) {
    const page = live(id);
    const { generation } = pages.get(page);
    const frames = page.frames();
    for (const frame of frames) {
      if (/\b(log-?in|sign-?in|password|checkout|payment|mfa|2fa|otp)\b/i.test(URL.parse(frame.url())?.pathname) ||
          await frame.locator(`:is(${sensitive}):visible`).count()) {
        throw new DriverError('Screenshots are disabled on sign-in, verification or payment screens.');
      }
    }
    const jpeg = await page.screenshot({ type: 'jpeg', quality: 70, fullPage: false, scale: 'css', timeout,
      mask: frames.map(frame => frame.locator(fields)) });
    live(id);
    if (generation !== pages.get(page).generation || frames.length !== page.frames().length) throw new DriverError('Frames changed. Try again.');
    return jpeg.toString('base64');
  }

  return { tabs, inspect, act, screenshot, cleanup };
}
