import { randomUUID } from 'node:crypto';

export class DriverError extends Error {}

const timeout = 8_000;
const timedOut = 'Chrome timed out. Inspect before continuing.';
const limit = 12_000;
const fields = 'input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=searchbox], [role=combobox], [role=spinbutton]';
const sensitive = 'input[type=password], [autocomplete*=password i], [autocomplete*=one-time-code i], [autocomplete*=cc- i], input[name*=otp i], input[name*=cvc i], input[name*=cardnumber i]';
const keys = new Set(['Enter', 'Tab', 'Shift+Tab', 'Escape', 'Space', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

// These Playwright operations have no timeout option.
async function bounded(operation, ms = timeout, message = timedOut) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new DriverError(message)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

function remaining(deadline, message = timedOut) {
  const ms = deadline - Date.now();
  if (ms <= 0) throw new DriverError(message);
  return ms;
}

function webUrl(url) {
  const parsed = URL.parse(url);
  if (parsed?.href === 'about:blank') return parsed;
  if (parsed && ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) return parsed;
}

// Contenteditable areas and some input types appear as generic nodes, not textboxes.
// Resolve them first: the final page snapshot must own Playwright's latest refs.
async function editors(page, clean) {
  const deadline = Date.now() + 3000;
  const expired = 'Editor scan timed out. Inspect again.';
  const refs = new Set();
  // Playwright may inline a nameless contenteditable's text into its parent.
  const inlined = new Set();
  for (const frame of page.frames()) {
    const budget = remaining(deadline, expired);
    const areas = frame.locator('[contenteditable]:not([contenteditable=false]), input:is([type=date],[type=time],[type=datetime-local],[type=month],[type=week],[role])');
    for (const area of await bounded(areas.all(), budget, expired)) {
      const scan = Math.min(300, remaining(deadline, expired));
      let nodes;
      try {
        nodes = await area.ariaSnapshotJSON({ mode: 'ai', timeout: scan });
      } catch {
        // A detached editor must not spoil a whole inspection. Never fall
        // through to a raw page snapshot if we missed a still-visible field.
        const check = Math.min(300, remaining(deadline, expired));
        if (await bounded(area.isVisible(), check, expired)) {
          throw new DriverError('Could not mask a visible editor. Inspect again.');
        }
        continue;
      }
      for (const node of nodes) {
        if (node.ref) refs.add(node.ref);
        if (node.text) inlined.add(clean(node.text));
      }
    }
  }
  inlined.delete('');
  return { refs, inlined };
}

function* lines(nodes, clean, editable, inlined) {
  for (const node of nodes) {
    if (typeof node === 'string') {
      const text = clean(node);
      if (!inlined?.has(text)) yield { text };
      continue;
    }
    const { role, ref } = node;
    const field = editable.has(ref) || /^(textbox|searchbox|combobox|spinbutton|slider)$/.test(role);
    const generic = role === 'text' || role === 'generic';
    // Playwright may inline a value into a generic text fragment, not into
    // an unrelated button's accessible name. Keep controls and their children.
    const fragment = generic && node.cursor !== 'pointer';
    const name = clean(node.name || '');
    const label = (field && node.name === node.text) || (fragment && inlined?.has(name)) ? '' : name;
    const raw = field ? '' : clean(node.text || '');
    const text = fragment && inlined?.has(raw) ? '' : raw;
    const flags = ['checked', 'disabled', 'selected', 'expanded', 'pressed', 'required'].filter(k => node[k]);
    if (!generic || field || label || text || node.cursor === 'pointer') {
      const description = [field && generic ? 'textbox' : generic ? '' : role, label, ...flags, text !== label && text];
      yield { ref, text: description.filter(Boolean).join(' '), url: node.url };
    }
    if (!field && node.children) yield* lines(node.children, clean, editable, inlined);
  }
}

export function createDriver(context) {
  function clean(text) {
    return text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()
      .replace(/https?:\/\/[^\s]+/gi, url => webUrl(url)?.origin ?? '[URL]')
      .replace(/\b(token|password|secret|api[_-]?key|authorization)\s*[:=]\s*\S+/gi, '$1=[hidden]')
      .replace(/[\w-]{32,}/g, '[hidden]');
  }
  function check(url) {
    if (!webUrl(url)) throw new DriverError('Use a regular HTTP(S) page or about:blank.');
  }

  const pages = new WeakMap();
  // Playwright’s closeTabsOnDisconnect also closes personal tabs dragged into
  // the group. Track only our fresh tab, newPage results and their popups.
  const owned = new WeakSet();
  const closing = new WeakMap();
  const creating = new Set();
  let session = 0;
  function own(page) {
    if (!owned.has(page)) {
      owned.add(page);
      page.on('popup', own);
    }
    return page;
  }
  async function closeTab(page) {
    if (!owned.has(page) || !context.pages().includes(page) || page.isClosed()) return;
    if (!closing.has(page)) {
      closing.set(page, bounded(page.close(), 3_000)
        .then(() => owned.delete(page))
        .finally(() => closing.delete(page)));
    }
    return closing.get(page);
  }
  const initial = context.pages();
  if (initial.length === 1 && initial[0].url() === 'about:blank') own(initial[0]);

  async function cleanup() {
    session++;
    // Leave time for tab closes and the disconnect inside the CLI's five-second limit.
    if (creating.size) await bounded(Promise.allSettled(creating), 1_000).catch(() => {});
    const allCreated = creating.size === 0;
    const results = await Promise.allSettled(context.pages().map(closeTab));
    return allCreated && results.every(result => result.status === 'fulfilled');
  }

  function live(id) {
    const page = id && context.pages().find(p => pages.get(p)?.id === id);
    if (!page || page.isClosed()) throw new DriverError('Tab no longer shared. Refresh the tab list.');
    check(page.url());
    return page;
  }

  async function tabs() {
    const rows = await Promise.all(context.pages().map(async page => {
      if (!webUrl(page.url())) return;
      if (!pages.has(page)) {
        const state = { id: randomUUID(), generation: 0 };
        pages.set(page, state);
        const invalidate = () => { state.view = undefined; state.generation++; };
        page.on('framenavigated', invalidate);
        page.on('framedetached', invalidate);
        page.on('close', invalidate);
      }
      const title = await bounded(page.title(), 1000).catch(() => '');
      const url = webUrl(page.url());
      if (url && context.pages().includes(page)) {
        return { page: pages.get(page).id, title: clean(title).slice(0, 160), url: url.origin === 'null' ? 'about:blank' : url.origin.slice(0, 320) };
      }
    }));
    return rows.filter(Boolean);
  }

  async function inspect({ page: id, find = '', cursor = 0 }) {
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new DriverError('Use the cursor returned by inspect.');
    const page = live(id);
    const state = pages.get(page);
    const { generation } = state;
    state.view = undefined;
    const { refs: editable, inlined } = await editors(page, clean);
    const tree = await page.ariaSnapshotJSON({ mode: 'ai', timeout });
    live(id);
    if (generation !== state.generation) throw new DriverError('Page changed. Inspect again.');
    const view = { snapshot: randomUUID(), refs: new Map(), editable };
    state.view = view;
    const needle = find.toLowerCase();
    let text = '', index = 0;
    for (const line of lines(tree, clean, editable, inlined)) {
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
      const now = lines(tree, clean, view.editable).find(line => line.ref === ref);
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
        const started = session;
        const ready = context.newPage().then(own).finally(() => creating.delete(ready));
        creating.add(ready);
        let tab;
        try {
          tab = await bounded(ready);
          if (started !== session) throw new DriverError('Session closed before the new tab opened.');
        } catch (error) {
          // A timeout cannot cancel Playwright's request. Never navigate its late result.
          ready.then(closeTab).catch(() => {});
          throw error;
        }
        try {
          live(id);
          if (!context.pages().includes(tab) || tab.isClosed()) throw new DriverError('New tab no longer shared.');
          await tab.goto(url, navigation);
          check(tab.url());
        } catch (error) {
          try { await closeTab(tab); }
          catch { throw new DriverError('Navigation failed and the new tab could not be closed. Check Chrome.'); }
          throw error;
        }
        break;
      }
      case 'navigate': await page.goto(url, navigation); break;
      case 'back': await page.goBack(navigation); break;
      case 'click': await target.click(options); break;
      case 'hover': await target.hover(options); break;
      case 'fill': await target.fill(value, options); break;
      case 'select': await target.selectOption(value, options); break;
      case 'press': if (target) await target.press(key, options); else await bounded(page.keyboard.press(key)); break;
      case 'scroll': await bounded(page.mouse.wheel(0, action.dy)); break;
      case 'wait': await page.getByText(action.text).first().waitFor({ state: 'visible', timeout }); break;
      default: throw new DriverError('Unsupported browser action.');
    }
    live(id);
  }

  async function screenshot({ page: id }) {
    const page = live(id);
    const { generation } = pages.get(page);
    const frames = page.frames();
    const deadline = Date.now() + timeout;
    for (const frame of frames) {
      const path = URL.parse(frame.url())?.pathname ?? '';
      // Word boundaries miss paths like /user_login, /signinV2 and /checkout2.
      const decoded = path.replace(/%([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/([a-z])([A-Z])/g, '$1-$2');
      const budget = remaining(deadline);
      if (/log[-_ ]?in|sign[-_ ]?in|pass[-_ ]?word|check[-_ ]?out|payment|mfa|2fa|(?:^|[^a-z])otp/i.test(decoded) ||
          await bounded(frame.locator(`:is(${sensitive}):visible`).count(), budget)) {
        throw new DriverError('Screenshots are disabled on sign-in, verification or payment screens.');
      }
    }
    const jpeg = await page.screenshot({ type: 'jpeg', quality: 70, fullPage: false, scale: 'css', timeout: remaining(deadline),
      mask: frames.map(frame => frame.locator(fields)) });
    live(id);
    if (generation !== pages.get(page).generation || frames.length !== page.frames().length) throw new DriverError('Frames changed. Try again.');
    return jpeg;
  }

  return { tabs, inspect, act, screenshot, cleanup };
}
