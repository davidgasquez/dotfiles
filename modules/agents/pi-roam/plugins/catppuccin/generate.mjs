// Build-time only. The installed web facet needs neither NixOS nor Node.
import { readFileSync, writeFileSync } from 'node:fs';

const source = process.argv[2] ?? '/etc/nixos/modules/agents/pi/themes/frappe.json';
const { vars: palette, colors } = JSON.parse(readFileSync(source, 'utf8'));
const tokens = new Map();
function color(name, key, alpha = '') {
  const value = palette[key];
  if (!/^#[a-f0-9]{6}$/i.test(value)) throw Error(`Missing or invalid color: ${key}`);
  tokens.set(`color-${name}`, value + alpha);
}
function states(name, normal, hover, pressed) {
  color(name, normal);
  color(name + '-hover', hover);
  color(name + '-active', pressed);
}

const accent = colors.accent;
color('background-canvas', 'base');
color('background-surface', 'mantle');
color('background-activity', 'text', '0d');
color('background-backdrop', 'crust', '80');
color('background-scrim', 'crust', 'aa');
color('background-scrim-hover', 'crust', '40');
color('background-skeleton', 'surface1');
color('background-switch', 'overlay2');
color('background-switch-knob', 'crust');
color('border-edge', colors.borderMuted);
color('border-secondary', colors.border);
color('border-primary', 'overlay1');
color('focus-ring', accent);
color('focus-halo', accent, '80');
color('focus-halo-negative', 'red', '80');
color('text-primary', colors.text);
color('text-secondary', colors.muted);
color('text-link', colors.mdLink);
color('text-on-primary-fill', 'crust');
color('text-on-inverse-fill', 'crust');
color('text-on-secondary-fill', 'text');
color('icon-on-selected-fill', 'crust');

// The stock checkbox, slider, radio and icon tokens alias these on :root.
states('background-fill-primary', accent, 'pink', 'lavender');
states('background-fill-selected', accent, 'pink', 'lavender');
states('background-fill-primary-neutral', 'subtext1', 'text', 'subtext0');
states('background-fill-inverse', 'text', 'subtext1', 'subtext0');
states('background-fill-secondary', colors.selectedBg, 'surface1', 'surface2');
const meanings = { information: 'blue', positive: colors.success, negative: colors.error, warning: colors.warning };
for (const [kind, hue] of Object.entries({ accent, neutral: 'text', ...meanings })) {
  const stem = kind === 'accent' ? 'background-fill-ghost' : `background-fill-ghost-${kind}`;
  color(stem + '-hover', hue, '1a');
  color(stem + '-active', hue, '33');
}
for (const [kind, hue] of Object.entries(meanings)) {
  color(`text-${kind}`, hue);
  color(`border-${kind}`, hue);
  if (kind !== 'information') color(`focus-ring-${kind}`, hue);
  const primary = `color-background-fill-primary-${kind}`;
  const secondary = `color-background-fill-secondary-${kind}`;
  color(`background-fill-primary-${kind}`, hue);
  color(`text-on-secondary-fill-${kind}`, hue);
  for (const [suffix, percent] of [['', 10], ['-hover', 16], ['-active', 22]]) {
    // Red and blue text need a darker hover/pressed surface to keep 4.5:1.
    const tint = kind === 'negative' ? { '': 7, '-hover': 10, '-active': 13 }[suffix]
      : kind === 'information' && suffix === '-active' ? 18 : percent;
    tokens.set(secondary + suffix, `color-mix(in srgb, ${palette[hue]} ${tint}%, ${palette.crust})`);
    if (suffix) tokens.set(primary + suffix, `color-mix(in srgb, ${palette.text} ${percent}%, ${palette[hue]})`);
  }
}
color('text-code', colors.mdCodeBlock);
for (const name of ['keyword', 'function', 'variable', 'string', 'number', 'type', 'punctuation']) {
  color(`text-code-${name}`, colors['syntax' + name[0].toUpperCase() + name.slice(1)]);
}
// Brighter than the CLI's dim comments on the web's tinted code blocks.
color('text-code-comment', 'subtext0');
['mauve', 'peach', 'green', 'lavender', 'teal', 'yellow'].forEach((key, i) => color(`text-message-sender-${i+1}`, key));
['mauve', 'blue', 'green', 'peach', 'teal', 'pink', 'yellow', 'red', 'sky', 'lavender'].forEach((key, i) => color(`background-fill-data-viz-${(i+1)*100}`, key));
for (const family of ['ui', 'prose']) tokens.set(`font-family-${family}`, 'Inter, var(--primitive-font-family-sans-serif)');
tokens.set('font-family-code', '"JetBrains Mono", var(--primitive-font-family-mono)');

// Match chrome's explicit mode and the browser fallback without a JS theme listener.
const chat = ['chat', 'rail', 'activity', 'composer', 'polish'].map(name => readFileSync(new URL(name + '.css', import.meta.url), 'utf8')).join('\n');
const keys = new Set([...chat.matchAll(/var\(--ctp-(\w+)\)/g)].map(m => m[1]));
keys.delete('rule');
function rule(selector) {
  const lines = [...tokens].map(([key, value]) => `  --semantic-${key}: ${value};`);
  for (const key of keys) {
    if (!palette[key]) throw Error('Missing palette color: ' + key);
    lines.push(`  --ctp-${key}: ${palette[key]};`);
  }
  return [selector + ' {', ...lines, `  --ctp-rule: ${palette.text}21;`,
    `  accent-color: ${palette[accent]};`, '  @media (forced-colors: none) {',
    chat.trim().replace(/^./gm, '    $&'), '  }', '}'].join('\n');
}
writeFileSync(new URL('./frappe.css', import.meta.url), `/* Catppuccin Frappé — generated by generate.mjs */
${rule('html:root[data-color-scheme="dark"]')}

@media (prefers-color-scheme: dark) {
${rule('html:root:not([data-color-scheme])')}
}
`);
