// Chromium keeps a whole-app :has() invalidation after the first rail
// collapse. Mirror the title-row flag instead, only on the exact three
// Coding rules we know. Never touch files or replace a sheet's contents.
const hasUp = ':has([data-title-row="up"])';
const localUp = '[data-ctp-row-up]';

// Require the same CSS module prefix for all parts, without pinning a build hash.
const selector = /^\.([\w-]+_coding)_app:has\(\[data-title-row="up"\]\) \.\1_sidebar\[data-collapsed\](?: > \.\1_(?:titleRow|compactTop))?$/;

function compactRules() {
  for (const sheet of document.styleSheets) {
    if (sheet.disabled || (sheet.href && new URL(sheet.href).origin !== location.origin)) continue;
    try {
      const matches: CSSStyleRule[] = [];
      for (const rule of sheet.cssRules) {
        if (!(rule instanceof CSSStyleRule) || !rule.selectorText.includes(hasUp)) continue;
        if (selector.test(rule.selectorText)) matches.push(rule);
      }
      if (matches.length === 3 && matches.some(rule => rule.style.getPropertyValue('--band'))) return matches;
    } catch { /* A sheet we can't read is never a candidate. */ }
  }
  return [];
}

export function compactRail() {
  if (!/Chrom(e|ium)\//.test(navigator.userAgent)) return;
  const rules = compactRules();
  if (!rules.length) return;
  const originals = rules.map(rule => ({ rule, before: rule.selectorText, after: rule.selectorText.replace(hasUp, localUp) }));
  function restore() {
    for (const { rule, before, after } of originals) {
      try { if (rule.selectorText === after) rule.selectorText = before; }
      catch { /* The host may have unloaded the sheet. */ }
    }
  }
  try {
    for (const { rule, after } of originals) {
      rule.selectorText = after;
      if (rule.selectorText !== after) { restore(); return; }
    }
    return restore;
  } catch { restore(); }
}

export function mirrorTitleRow(app: HTMLElement) {
  // Pi sets and removes data-title-row in a layout effect. A switch may
  // detach the old element before its attribute removal, so watch its path too.
  const observer = new MutationObserver(sync);
  function sync() {
    observer.disconnect();
    const top = app.querySelector('[data-title-row="up"]');
    app.toggleAttribute('data-ctp-row-up', !!top);
    observer.observe(app, { subtree: true, attributeFilter: ['data-title-row'] });
    for (let p = top?.parentElement; p && p !== app; p = p.parentElement) {
      observer.observe(p, { childList: true });
    }
  }
  sync();
  return () => {
    observer.disconnect();
    app.removeAttribute('data-ctp-row-up');
  };
}

// Pi 1.10 removes data-title-row immediately before detaching the pane tree.
// Chromium restyles the outgoing chat on that attribute change because of the
// universal child reset. A pane's content never drags the window. Keep that
// reset in force even on teardown; top bands still set drag themselves.
export function steadyPanes() {
  if (!/Chrom(e|ium)\//.test(navigator.userAgent)) return;
  for (const sheet of document.styleSheets) {
    if (sheet.disabled || (sheet.href && new URL(sheet.href).origin !== location.origin)) continue;
    try {
      const rules = Array.from(sheet.cssRules).filter((r): r is CSSStyleRule => r instanceof CSSStyleRule);
      for (const rule of rules) {
        const before = rule.selectorText;
        const root = /^(\.[\w-]+_pane_splits_root)\[data-title-row\] > \*$/.exec(before)?.[1];
        if (!root || rule.style.length !== 1 || rule.style.getPropertyValue('--app-region') !== 'initial') continue;
        if (!rules.some(r => r.selectorText === `${root}[data-title-row]` && r.style.getPropertyValue('--app-region') === 'drag')) continue;
        const after = `${root} > *`;
        rule.selectorText = after;
        return () => {
          try { if (rule.selectorText === after) rule.selectorText = before; }
          catch { /* The owning stylesheet is no longer available. */ }
        };
      }
    } catch { /* Not readable or writable: leave the installed rule alone. */ }
  }
}
