// A single connection, reachable only through the parent Node process's IPC channel.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createDriver, DriverError } from './browser.mjs';

const extension = 'mmlmfjhmonkocbjadbfplnigmagldckm';
let driver, attaching;

async function attach({ home, group, profile, chrome, userDataDir, pairing, pi }) {
  if (!pairing) throw new DriverError('Chrome is not paired. Save an extension token first.');
  const data = process.env.XDG_DATA_HOME || join(home, '.local/share');
  const core = join(data, 'pi-roam/playwright-core');
  if (!existsSync(join(userDataDir, profile, 'Extensions', extension))) {
    throw new DriverError(`Install the Playwright Extension in Chrome (${profile}): https://chromewebstore.google.com/detail/playwright-extension/${extension}`);
  }
  if (!existsSync(chrome)) throw new DriverError('Google Chrome is not installed on this device.');
  if (!existsSync(join(core, 'package.json'))) throw new DriverError('Playwright Core missing. Apply the Pi Roam Home Manager configuration.');
  // Playwright passes its connect URL via a short-lived Chrome launcher. Avoid
  // putting it on the long-lived browser command line when Chrome is closed.
  if (!existsSync(join(userDataDir, 'SingletonSocket'))) {
    throw new DriverError('Open Google Chrome before using automatic connection.');
  }
  const { chromium } = createRequire(import.meta.url)(core);
  const url = new URL(`extension://chrome/${encodeURIComponent(profile)}`);
  url.searchParams.set('executablePath', chrome);
  url.searchParams.set('userDataDir', userDataDir);
  const browser = await chromium.connectOverCDP(url.href, {
    noDefaults: true, timeout: 15_000,
    headers: {
      'x-playwright-extension-client-name': `Pi Roam · ${group}`,
      'x-playwright-extension-tab-group-title': `Pi · ${group}`,
      'x-playwright-extension-token': pairing,
      'x-playwright-extension-background': 'true',
    },
  });
  // Loss of Chrome during cleanup is not an acknowledgement of tab closure.
  browser.on('disconnected', () => process.exit(1));
  return createDriver(browser.contexts()[0], pi);
}

async function run({ op, args }) {
  if (op === 'connect' && !driver) driver = await (attaching = attach(args));
  if (!driver) throw new DriverError('Connect to Chrome first.');
  if (op === 'inspect') return driver.inspect(args);
  if (op === 'screenshot') {
    const data = await driver.screenshot(args);
    return { type: 'image', data, mimeType: 'image/jpeg' };
  }
  if (op === 'act') await driver.act(args);
  return driver.tabs();
}

// The parent closes IPC on explicit disconnect, expiry, cancellation and exit.
// Keep the extension transport alive until Chrome has acknowledged tab closure.
process.once('disconnect', async () => {
  const active = driver ?? await attaching?.catch(() => undefined);
  process.exit(!active || await active.cleanup() ? 0 : 1);
});
process.on('message', async request => {
  let reply;
  try {
    reply = { result: await run(request) };
  } catch (error) {
    // Playwright diagnostics can include form values and full URLs. Never forward them.
    const message = error instanceof DriverError ? error.message : request.op === 'connect'
      ? 'Automatic Chrome connection failed. Check the extension and replace its token in Pi’s Chrome settings.'
      : 'Browser operation failed or timed out. Check shared tabs and inspect again before retrying.';
    reply = { error: message };
  }
  if (process.connected) process.send(reply, () => {});
});
