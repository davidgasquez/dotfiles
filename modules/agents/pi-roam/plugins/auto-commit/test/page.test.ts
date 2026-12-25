import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, sessionOf, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, ids, openPage, owner, person, PHONE, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

it("targets the chosen sidebar thread and preserves composer drafts and phone controls", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const context = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: [join(import.meta.dirname, ".."), TEST_MODEL_PROVIDER, ...(process.env.TEST_THEME ? [process.env.TEST_THEME] : [])],
    as: owner, viewport: DESKTOP, colorScheme: "dark",
  }, context);
  const { server, browser, as: by } = page;
  const folder = await mkdtemp(join(tmpdir(), "test-rail-"));
  try {
    const { id, session, other } = await server.host.root(async ctx => {
      const things = await ctx.get(Things, {});
      const workspace = await things.pi({}, ctx);
      const made = await makeWorkspace(things, Project, {
        workspace, name: "Example project", by: { kind: "person", person: by.person }, input: { folder },
      }, ctx);
      const provider = await testModelProvider(server, { by, workspace, script: ["Mock commit result"] }, context);
      const input = { model: { provider, model: ids.model("faux-1"), thinking: "off" as const } };
      const session = await makeWorkspace(things, SessionWorkspace, {
        workspace: made.workspace, name: "Sample session", by: { kind: "person", person: by.person }, input,
      }, ctx);
      const other = await makeWorkspace(things, SessionWorkspace, {
        workspace: made.workspace, name: "Other thread", by: { kind: "person", person: by.person },
        input,
      }, ctx);
      return { id: made.workspace, session: session.workspace, other: other.workspace };
    }, context);
    await person(server, { name: "Co-author", in: [session] }, context);
    await page.open("/?app=pi.coding.app");
    if (!await browser.evaluate(`!!document.querySelector('[data-coding-row="${session}"]')`)) {
      await browser.click(`[data-coding-fold="${id}"]`);
    }
    await browser.click(`a[data-coding-row="${session}"]`);
    const commit = 'button[data-auto-commit]';
    const action = '[data-coding-action="david.auto-commit.commit"]';
    const item = `[data-coding-item="${other}"]`;
    const more = `${item} [data-coding-more]`;
    const row = `[data-coding-row="${other}"]`;
    await browser.wait("document.querySelector('[data-main-foot] [data-message]')");
    const link = await browser.box(row);
    await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: link.x + 15, y: link.y + 5 });
    await browser.wait(`document.querySelector('${item} ${commit}')?.checkVisibility({ opacityProperty: true })`);
    assert.equal(await browser.evaluate(`!!document.querySelector('[data-coding-row="${id}"] ~ * ${commit}')`), false);
    assert.equal(await browser.evaluate(`!!document.querySelector('[data-pane-group-end] ${commit}')`), false);
    const menu = await browser.box(more);
    const branch = await browser.box(`${item} ${commit}`);
    if (process.env.TEST_THEME) {
      const archive = `${item} [data-ctp-archive]`;
      await browser.wait(`document.querySelector('${archive}')`);
      const appearance = (button: string) => browser.evaluate(`(() => {
        const el = document.querySelector('${button}');
        const svg = el.querySelector('svg').getBoundingClientRect();
        return [el.offsetWidth, el.offsetHeight, svg.width, svg.height, getComputedStyle(el).color];
      })()`);
      assert.deepEqual(await appearance(`${item} ${commit}`), await appearance(archive));
      const check = await browser.box(archive);
      assert.ok(branch.x < check.x && check.x < menu.x, "Commit, Archive, ⋯");
      const status = `document.querySelector('${item} [data-coding-status]')`;
      await browser.evaluate(`${status}.appendChild(document.createElement('span')).dataset.sessionMark = 'working'`);
      assert.equal(await browser.evaluate(`document.querySelector('${item} ${commit}').checkVisibility()`), false);
      assert.equal((await browser.box(archive)).x, check.x, "Archive stays put while the thread works");
      await browser.evaluate(`${status}.lastElementChild.remove()`);
    } else {
      assert.ok(branch.x < menu.x && menu.x - branch.x < 52, "Commit immediately before ⋯ without Archive");
    }
    // Real submissions, but only to the scripted model. No confirmation click.
    async function sent(workspace: typeof session, count: number) {
      await server.host.root(async ctx => {
        const control = await ctx.get(SessionControl, { session: sessionOf(workspace) });
        for (;;) {
          const result = await control.answer({ entries: 30 }, ctx);
          if (result.state === "idle" && result.answers.length >= count) {
            assert.equal(result.answers.length, count);
            break;
          }
          await delay(30, undefined, { signal: context.abortSignal });
        }
      }, context);
      assert.equal(await browser.evaluate("!!document.querySelector('[data-things-confirm]')"), false);
      await browser.wait(`!document.querySelector('[data-coding-row="${workspace}"] ~ * [data-session-mark="working"]')`);
    }
    await browser.click(`${item} ${commit}`);
    await sent(other, 1);
    await browser.click(more);
    await browser.wait(`document.querySelector('${action}')`);
    assert.equal(await browser.evaluate(`document.querySelector('${action}').textContent.trim()`), "Commit");
    await browser.click(action);
    await sent(other, 2);
    assert.ok(await browser.evaluate(`!!document.querySelector('[data-coding-row="${session}"][aria-current="page"]')`));
    const editor = '[data-main-foot] [data-message]';
    await browser.click(editor);
    await browser.type(editor, "unfinished draft");
    for (const type of ["rawKeyDown", "keyUp"]) {
      await browser.call("Input.dispatchKeyEvent", { type, key: "G", code: "KeyG", windowsVirtualKeyCode: 71, modifiers: 10 });
    }
    await sent(session, 1);
    await browser.click(editor);
    const input = `document.querySelector('${editor}').textContent`;
    assert.equal(await browser.evaluate(input), "unfinished draft");
    await browser.call("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    await browser.call("Input.insertText", { text: "/comm" });
    await browser.wait(`document.body.innerText.includes("Review, commit and push changes")`);
    await browser.call("Input.insertText", { text: "it" });
    await browser.wait(`document.querySelector('${editor}[data-popup-open]')`);
    await browser.enter(); // The open list owns the first Enter.
    await browser.wait(`${input} === '/commit '`);
    assert.equal(await browser.evaluate("!!document.querySelector('[data-things-confirm]')"), false);
    await browser.enter();
    await sent(session, 2);
    assert.equal(await browser.evaluate(input), "");
    await browser.type(editor, "/comm");
    await browser.wait(`document.body.innerText.includes("Review, commit and push changes")`);
    await browser.enter(); // Accept the suggestion, then click Send.
    await browser.wait(`${input}.trimEnd() === '/commit'`);
    await browser.click("[data-main-foot] [data-composer-send]");
    await sent(session, 3);
    assert.equal(await browser.evaluate(input), "");
    // Send's menu is a portal, not a child of the composer. Opening it
    // must not submit; choosing Queue still addresses Pi.
    await browser.type(editor, "/commit ");
    const send = "[data-main-foot] [data-composer-send]";
    const box = await browser.box(send);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await browser.call("Input.dispatchMouseEvent", { type, x: box.x + 5, y: box.y + 5, button: "right", clickCount: 1 });
    }
    await browser.wait("document.querySelector('[data-composer-send-menu]')");
    assert.equal(await browser.evaluate("!!document.querySelector('[data-things-confirm]')"), false);
    await browser.click('[data-composer-send-as="followUp"]');
    await sent(session, 4);
    assert.equal(await browser.evaluate(input), "");

    await browser.click('[data-composer-chat-mode="off"]');
    await browser.type(editor, "/commit ");
    await browser.wait(`!document.querySelector('${editor}[data-popup-open]')`);
    for (const type of ["rawKeyDown", "keyUp"]) {
      await browser.call("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 });
    }
    await sent(session, 5);
    await browser.click('[data-composer-chat-mode="on"]');

    await browser.size({ ...PHONE, width: 320 });
    await browser.wait("document.querySelector('[data-standalone-phone-bar]')");
    assert.equal(await browser.evaluate(`!!document.querySelector('[data-standalone-phone-bar] ${commit}')`), false);
    await browser.click("[data-coding-rail-open]");
    await browser.wait(`document.querySelector("[data-coding-drawer]")?.getBoundingClientRect().left === 0`);
    await browser.click(more);
    await browser.wait(`document.querySelector('[data-coding-menu-sheet] ${action}')`);
    assert.equal(await browser.evaluate(`document.querySelector('${action}').textContent.trim()`), "Commit");
    await browser.click(action);
    await sent(other, 3);
    await browser.wait("!document.querySelector('[data-coding-menu-sheet]')");
    await browser.escape();
    await browser.wait("!document.querySelector('[data-coding-drawer]')");
    await browser.click(editor);
    // Shrinking a focused phone viewport is how Roam detects the keyboard.
    await browser.size({ ...PHONE, width: 320, height: 535 });
    await browser.wait("document.querySelector('[data-main-foot] [data-keyboard-up]')");
    assert.equal(await browser.evaluate("document.querySelector('[data-main-foot] [data-composer-footer]').offsetHeight"), 0);
    assert.equal(await browser.evaluate("document.querySelector('[data-main-foot] [data-composer-below]').offsetHeight"), 0);
    await browser.type(editor, "/comm");
    await browser.wait('document.body.innerText.includes("Review, commit and push changes")');
    await browser.enter();
    await browser.wait(`${input}.trimEnd() === '/commit'`);
    await browser.click("[data-main-foot] [data-composer-send]");
    await sent(session, 6);
    assert.equal(await browser.evaluate(input), "");
    await browser.size(DESKTOP);
    await browser.wait(`document.querySelector('${more}')?.checkVisibility()`);
    await browser.click(more);
    await browser.wait(`document.querySelector('${action}')`);
    await browser.click('[data-coding-action="pi.coding.pin"]');
    const pinned = `[data-coding-pinned-item="${other}"] ${commit}`;
    await browser.wait(`document.querySelector('${pinned}')`);
    await browser.click(pinned);
    await sent(other, 4);
    assert.ok(await browser.evaluate(`!!document.querySelector('[data-coding-row="${session}"][aria-current="page"]')`));
    await browser.click(row);
    await browser.wait("document.querySelector('[data-transcript]')?.innerText.includes('Mock commit result')");
    assert.match(await browser.evaluate<string>("document.querySelector('[data-transcript]').innerText"), /Auto-commit: spawn one Pi subagent/);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } catch (error) {
    console.log(await browser.evaluate("document.body.innerText"), browser.errors, server.errors);
    throw error;
  } finally {
    await page.close(BACKGROUND_CONTEXT);
    await rm(folder, { recursive: true, force: true });
  }
});
