import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, sessionOf, until, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { type Browser, BROWSER_SKIP, DESKTOP, openPage, owner, person, PHONE, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { recordUsage, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { History, Limits } from "../plugin.ts";
import { summarize, tokens } from "../stats.ts";
import { dayOf, growth } from "../store.ts";

it("rebases rewound counters, ignores repeat reports and counts cache writes once", () => {
  const line = { provider: "openai", model: "gpt", input: 20, output: 4, cacheRead: 70, cacheWrite: 10, cost: 0.5 };
  assert.equal(growth(line, line), undefined);
  assert.equal(growth({ ...line, input: 0 }, line), undefined);
  assert.deepEqual(growth({ ...line, output: 7, cost: 0.75 }, line),
    { ...line, input: 0, output: 3, cacheRead: 0, cacheWrite: 0, cost: 0.25 });
  const session = uuidv7() as ReturnType<typeof sessionOf>;
  const rows = [{ ...line, session, day: "2026-01-01" }, { ...line, session, day: "2025-12-31" }];
  const { totals, items, rate } = summarize(rows, "model");
  assert.equal(tokens(totals), 208);
  assert.equal(rate, 0.7);
  assert.deepEqual(items, [{ key: "gpt", tokens: 208, cost: 1 }]);
  assert.equal(summarize(rows, "day").items.length, 2);
  assert.equal(summarize([{ ...rows[0]!, cost: 0 }], "provider").missing, true);
  assert.equal(dayOf(new Date(2026, 0, 1), 7), "2025-12-26");
});

const plugin = join(import.meta.dirname, "..");

async function checkFooter(browser: Browser) {
  await browser.wait(`document.querySelector('[data-coding-rail-foot] > [data-usage-button][aria-label="Usage"] + [data-coding-inbox-entry]')`);
  assert.equal(await browser.evaluate(`(() => {
    const usage = document.querySelector('[data-usage-button]');
    const inbox = usage.nextElementSibling;
    const foot = usage.parentElement;
    const u = usage.getBoundingClientRect(), i = inbox.getBoundingClientRect();
    return u.width > 0 && u.width === i.width && u.right <= i.left && u.top === i.top &&
      foot.scrollWidth <= foot.clientWidth && document.querySelectorAll('[data-usage-button]').length === 1;
  })()`), true);
}

it("leaves no rail control or command for non-owners", { skip: BROWSER_SKIP, timeout: 20000 }, async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(30000), BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: [plugin], viewport: DESKTOP, as: async (server, ctx) => {
      const pi = await server.host.root(async host => (await host.get(Things, {})).pi({}, host), ctx);
      return person(server, { name: "Guest", in: [pi], role: "viewer" }, ctx);
    },
  }, ctx);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { browser } = page;
  await page.open("/?app=pi.coding.app");
  await browser.wait(`document.querySelector('[data-coding-section="david.usage.section"]:empty')`);
  await browser.click("[data-command-menu-button]");
  await browser.wait(`document.querySelector('[data-command-row="Hide sidebar"]')`);
  assert.equal(await browser.evaluate(`document.querySelector('[data-usage-button], [data-command-row="Usage"]') === null`), true);
  assert.deepEqual(browser.errors, []);
});

it("tracks model history across restarts and opens it from the Coding rail and command menu", async t => {
  const bin = await mkdtemp(join(tmpdir(), "usage-test-"));
  const path = process.env.PATH;
  t.after(async () => { process.env.PATH = path; await rm(bin, { recursive: true, force: true }); });
  const groups = [{ buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.8 }] }];
  const sample = JSON.stringify({ status: "SUCCESS", command: { data: { groups } } });
  await writeFile(join(bin, "agy"), `#!${process.execPath}\nconsole.log('${sample}');`, { mode: 0o700 });
  await writeFile(join(bin, "codex"), `#!${process.execPath}
    import { createInterface } from "node:readline";
    for await (const line of createInterface({ input: process.stdin })) {
      const { id } = JSON.parse(line);
      if (id === 1) console.log(JSON.stringify({ id, result: {} }));
      if (id === 2) console.log(JSON.stringify({ id, result: { rateLimits: { primary: { usedPercent: 35 } } } }));
    }`, { mode: 0o700 });
  process.env.PATH = `${bin}:${path}`;
  const ctx = withAbortSignal(AbortSignal.timeout(40000), BACKGROUND_CONTEXT);
  const options = { plugins: [plugin, join(plugin, "../catppuccin"), TEST_MODEL_PROVIDER] };
  const page = BROWSER_SKIP ? null : await openPage({ ...options, viewport: DESKTOP, colorScheme: "dark", as: owner }, ctx);
  const server = page?.server ?? await testServer(options, ctx);
  const harness = await testHarness(server, { plugins: [plugin] }, ctx);
  t.after(async () => {
    await harness.close(BACKGROUND_CONTEXT);
    await (page ? page.close(BACKGROUND_CONTEXT) : server.close(BACKGROUND_CONTEXT));
  });
  const guest = await server.client(await person(server, { name: "Guest" }, ctx), ctx);
  await guest.root(async user => {
    await assert.rejects(user.get(History, { days: 1 }), { code: "forbidden" });
    await assert.rejects(user.get(Limits, { source: "codex" }), { code: "forbidden" });
  }, ctx);
  const client = await server.client(page?.as ?? await owner(server, ctx), ctx);
  await client.root(async user => {
    const history = await user.get(History, { days: 1 });
    const browser = page?.browser;
    if (browser && page) {
      await page.open("/?app=pi.coding.app");
      await checkFooter(browser);
      await browser.click("[data-usage-button]");
      await browser.wait(`document.querySelector('[data-usage-panel]')?.innerText.includes('No usage')`);
    }
    for (const n of [1, 2]) {
      if (n === 2) await harness.restart(ctx);
      const { durable } = await harness.harness(ctx);
      await durable.commit(tx => recordUsage(tx, ROOT_CONVERSATION_ID, "models", "antigravity/gemini-4-neon", {
        input: 4324, output: 96, cacheRead: 19313, cacheWrite: 0, reasoning: 58, totalTokens: 11890,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      }), ctx);
      const { rows } = await until(history.rows, list => (list.rows[0]?.output ?? 0) >= 96 * n, user);
      assert.equal(rows.length, 1);
      const row = rows[0]!;
      assert.equal(row.session, harness.session);
      assert.equal(row.model, "gemini-4-neon");
      assert.equal(tokens(row), 23733 * n);
      assert.ok(Math.abs(row.cost - 0.01730895 * n) < 1e-10);
    }
    const { durable } = await harness.harness(ctx);
    // A tool charge affects the native session total, never the model history.
    await durable.commit(tx => recordUsage(tx, ROOT_CONVERSATION_ID, "tools", "test-tool", {
      input: 5, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 6,
      cost: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0, total: 3 },
    }), ctx);
    await durable.commit(tx => recordUsage(tx, ROOT_CONVERSATION_ID, "models", "openai-codex/gpt-6.3-astra", {
      input: 3500, output: 100, cacheRead: 12000, cacheWrite: 0, totalTokens: 15600,
      cost: { input: 0.07, output: 0.01, cacheRead: 0.02, cacheWrite: 0, total: 0.10 },
    }), ctx);
    const { rows } = await until(history.rows, list => list.rows.length === 2, user);
    assert.equal(rows.find(r => r.provider === "openai-codex")?.cost, 0.10);
    assert.equal(summarize(rows, "session").items.length, 1);
    if (browser) {
      const panel = `document.querySelector('[data-usage-panel]')`;
      await browser.wait(`${panel}?.innerText.includes('$0.13')`);
      // The more expensive model used fewer tokens. Compare unrounded costs, not token counts.
      assert.deepEqual(await browser.evaluate(`Array.from(${panel}.querySelectorAll('[role="img"]'), e => e.ariaLabel)`),
        ["74.3% of estimated cost", "25.7% of estimated cost"]);
      assert.ok(await browser.evaluate(`${panel}.innerText.includes('80.6%')`));
      assert.match(await browser.text("[data-usage-panel]"), /exclude tool charges/);
      for (const [group, label] of [["provider", "OpenAI Codex"], ["day", dayOf()], ["session", "Agent"]]) {
        await browser.evaluate(`(() => {
          const select = ${panel}.querySelector('select');
          select.value = '${group}';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await browser.wait(`${panel}?.innerText.includes('${label}')`);
      }
      // The first render of Limits should already have both readings from the sidebar.
      const first = await browser.evaluate<string>(`new Promise(resolve => {
        const panel = ${panel};
        const observer = new MutationObserver(() => {
          if (!panel.querySelector('section')) return;
          observer.disconnect();
          resolve(panel.innerText);
        });
        observer.observe(panel, { childList: true, subtree: true });
        panel.querySelector('button:nth-child(2)').click();
      })`);
      assert.match(first, /65% left/);
      assert.match(first, /80% left/);
      assert.doesNotMatch(first, /Loading/);
      await writeFile(join(bin, "agy"), `#!${process.execPath}\nprocess.exit(1);`);
      const refresh = '[aria-label="Refresh limits · Antigravity"]';
      await browser.wait(`document.querySelector('${refresh}:enabled')`);
      await browser.click(refresh);
      await browser.wait(`${panel}?.innerText.includes('Out of date')`);
      assert.ok(await browser.evaluate(`${panel}.innerText.includes('80% left')`));
      await browser.escape();
      await browser.wait(`!${panel}`);
      await browser.evaluate(`document.querySelector('[data-coding-sidebar]').style.width = '11rem'`);
      await checkFooter(browser);
      await browser.click("[data-coding-rail-collapse]");
      await browser.wait(`document.querySelector('[data-coding-sidebar][data-collapsed] [data-usage-button] + [data-coding-inbox-entry]')`);
      await browser.click("[data-usage-button]");
      await browser.wait(`${panel}?.innerText.includes('$0.13')`);
      await browser.escape();
      await browser.wait(`!${panel}`);
      await browser.click("[data-coding-compact-top] [data-command-menu-button]");
      await browser.wait(`document.activeElement?.closest('[data-command-menu]')`);
      await browser.call("Input.insertText", { text: "Usage" });
      await browser.click('[data-command-row="Usage"]');
      await browser.wait(`${panel}?.innerText.includes('$0.13')`);
      assert.ok(await browser.evaluate(`!!document.querySelector('[data-coding-sidebar][data-collapsed]')`));
      await browser.escape();
      await browser.wait(`!${panel}`);
      await browser.size({ ...PHONE, width: 320 });
      await browser.click("[data-coding-rail-open]");
      await browser.wait(`document.querySelector("[data-coding-drawer]")?.getBoundingClientRect().left === 0`);
      await checkFooter(browser);
      await browser.click("[data-usage-button]");
      await browser.wait(`${panel}?.innerText.includes('$0.13')`);
      assert.ok(await browser.evaluate(`${panel}.scrollWidth <= ${panel}.clientWidth`));
      await browser.click("[data-sheet-frame] [data-sheet-close]");
      await browser.wait(`!${panel} && document.querySelector("[data-coding-drawer] [data-usage-button]")?.checkVisibility()`);
      assert.deepEqual(browser.errors, []);
    }
    // Native pricing wins even for catalog models. Unknown models keep their tokens, not a guessed cost.
    const turn = { input: 20, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 25 };
    await durable.commit(async tx => {
      await recordUsage(tx, ROOT_CONVERSATION_ID, "models", "antigravity/gemini-4-neon", {
        ...turn, cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 },
      });
      await recordUsage(tx, ROOT_CONVERSATION_ID, "models", "antigravity/gemini-other/unknown", {
        ...turn, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      });
    }, ctx);
    const updated = await until(history.rows, list => list.rows.length === 3, user);
    assert.equal(updated.rows.find(r => r.model === "gemini-other/unknown")?.cost, 0);
    const summary = summarize(updated.rows, "provider");
    assert.equal(summary.missing, true);
    assert.ok(Math.abs(summary.totals.cost - (0.13 + 2 * 0.01730895)) < 1e-10);
  }, ctx);
  assert.deepEqual(harness.errors, []);
  assert.deepEqual(server.errors, []);
});
