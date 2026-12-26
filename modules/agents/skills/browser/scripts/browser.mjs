#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';
import { createDriver, DriverError } from './driver.mjs';

const help = `tabs | inspect [tab] | find TEXT | more | screenshot | disconnect
navigate URL | new URL | back | click REF | hover REF | fill REF TEXT
select REF VALUE | press KEY [REF] | scroll DY | wait TEXT
Use a fresh inspection for each action. Text runs to the end of the line.`;
const secretTool = 'secret-tool';
// Keep the original keyring identifier so existing pairings still work.
const key = ['application', 'agent-browser', 'extension', 'playwright'];
const home = homedir();
const profile = join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'google-chrome');
const extension = 'mmlmfjhmonkocbjadbfplnigmagldckm';

async function connect(name) {
  if (!existsSync(join(profile, 'Default/Extensions', extension)))
    throw new DriverError(`Install the Playwright Extension in Chrome Default: https://chromewebstore.google.com/detail/playwright-extension/${extension}`);
  if (!existsSync(join(profile, 'SingletonSocket'))) throw new DriverError('Open Google Chrome first.');
  const saved = spawnSync(secretTool, ['lookup', ...key], { encoding: 'utf8', timeout: 5000 });
  const token = saved.stdout?.trim().replace(/^PLAYWRIGHT_MCP_EXTENSION_TOKEN=/, '');
  if (saved.error || (saved.status !== 0 && saved.stderr?.trim()))
    throw new DriverError('Cannot read the desktop keyring. Check that it is unlocked.');
  if (!token || !/^[\w-]{43}$/.test(token)) throw new DriverError('Missing or invalid pairing. Run browser.mjs pair in a private terminal.');
  const group = name ? `Agent · ${name}` : 'Agent';
  console.log(group, 'Connecting…');
  const url = new URL('extension://chrome/Default');
  url.searchParams.set('userDataDir', profile);
  url.searchParams.set('executablePath', join('/etc/profiles/per-user', userInfo().username, 'bin/google-chrome-stable'));
  return chromium.connectOverCDP(url.href, {
    noDefaults: true, timeout: 15000,
    headers: {
      'x-playwright-extension-client-name': group,
      'x-playwright-extension-tab-group-title': group,
      'x-playwright-extension-background': 'true',
      'x-playwright-extension-token': token,
    },
  });
}

function action(kind, arg) {
  const [ref, value] = arg.split(/ (.*)/s);
  switch (kind) {
    case 'navigate': case 'new': return { kind, url: arg };
    case 'click': case 'hover': return { kind, ref };
    case 'fill': case 'select':
      if (value !== undefined) return { kind, ref, value };
      break;
    case 'press': return { kind, key: ref, ref: value };
    case 'scroll':
      if (Number.isInteger(+arg) && Math.abs(+arg) <= 10000) return { kind, dy: +arg };
      break;
    case 'wait': return { kind, text: arg };
    case 'back': return { kind };
  }
  throw new DriverError(help);
}

async function session(browser) {
  const driver = createDriver(browser.contexts()[0]);
  const input = createInterface({ input: process.stdin, terminal: false });
  // Keep tab numbers stable even when the owner removes a tab from the group.
  const pages = [];
  let page, snapshot, find, next, idle;
  async function tabs() {
    const rows = await driver.tabs();
    for (const row of rows) {
      if (!pages.includes(row.page)) pages.push(row.page);
      console.log(pages.indexOf(row.page) + 1, row.url, row.title);
    }
    if (!rows.length) console.log('No shared tabs.');
    if (!page && rows.length === 1) page = rows[0].page;
  }
  async function command(line) {
    const [verb, arg = ''] = line.split(/ (.*)/s);
    if (verb === 'help') return console.log(help);
    if (verb === 'tabs') return tabs();
    if (verb === 'inspect' && arg) page = pages[Number(arg) - 1];
    if (!page) throw new DriverError('Choose a tab with inspect NUMBER.');
    if (verb === 'screenshot') {
      const file = join(tmpdir(), `browser-${randomUUID()}.jpg`);
      writeFileSync(file, await driver.screenshot({ page }), { mode: 0o600, flag: 'wx' });
      return console.log(file);
    }
    if (['inspect', 'find', 'more'].includes(verb)) {
      if (verb === 'more' && next === undefined) throw new DriverError('No more results.');
      const cursor = verb === 'more' ? next : 0;
      if (verb !== 'more') find = verb === 'find' ? arg : '';
      snapshot = next = undefined;
      const view = await driver.inspect({ page, find, cursor });
      snapshot = view.snapshot;
      next = view.next;
      console.log(view.text.trimEnd() || '(empty)');
      if (next !== undefined) console.log('[more]');
      return;
    }
    if (!snapshot) throw new DriverError('Inspect first.');
    const request = { page, snapshot, action: action(verb, arg) };
    snapshot = next = undefined;
    await driver.act(request);
    await tabs();
  }

  browser.on('disconnected', () => input.close());
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => input.close());
  const expire = () => setTimeout(() => input.close(), 15 * 60_000);
  try {
    await tabs();
    idle = expire();
    for await (const line of input) {
      if (line === 'disconnect') break;
      clearTimeout(idle);
      try { await command(line); }
      catch (error) {
        console.error(error instanceof DriverError ? error.message : 'Operation uncertain. Inspect before continuing.');
      }
      idle = expire();
    }
  } finally {
    clearTimeout(idle);
    input.close();
    const limit = setTimeout(() => process.exit(1), 5000);
    const clean = browser.isConnected() && await driver.cleanup();
    await browser.close();
    clearTimeout(limit);
    if (!clean) throw new DriverError('Disconnected. Check Chrome for remaining tabs.');
  }
}

const [option, ...args] = process.argv.slice(2);
const showHelp = [option, ...args].some(arg => arg === '--help' || arg === '-h');
const name = args[0]?.trim();
const named = option === '--name' && args.length === 1 && name && name.length <= 40 && !/[\p{Cc}\p{Cf}]/u.test(name);
if (option === 'pair' && !args.length) {
  if (!process.stdin.isTTY) {
    console.error('Pair from a private terminal.');
    process.exit(1);
  }
  console.log('Paste the token line from Playwright Extension → Manage clients.');
  process.exitCode = spawnSync(secretTool, ['store', '--label=Playwright Extension', ...key], { stdio: 'inherit' }).status ?? 1;
} else if (showHelp || (option !== undefined && !named)) {
  console.log('Usage: browser.mjs [--name "Short task name"] | pair');
  console.log(help);
  if (!showHelp) process.exitCode = 1;
} else {
  try { await session(await connect(name)); }
  catch (error) {
    // Playwright diagnostics can contain the extension token, URLs or form values.
    console.error(error instanceof DriverError ? error.message : 'Chrome connection failed. Check the extension and pairing.');
    process.exitCode = 1;
  }
}
