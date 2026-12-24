import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, openPage, owner, person, PHONE } from "@earendil-works/pi-roam/v1/testing";

it("confirms only sends to Pi, preserving drafts and the phone footer", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const context = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: [join(import.meta.dirname, "..")],
    as: owner, viewport: DESKTOP, colorScheme: "dark",
  }, context);
  const { server, browser, as: by } = page;
  const folder = await mkdtemp(join(tmpdir(), "test-rail-"));
  try {
    const { id, session } = await server.host.root(async ctx => {
      const things = await ctx.get(Things, {});
      const workspace = await things.pi({}, ctx);
      const made = await makeWorkspace(things, Project, {
        workspace, name: "Example project", by: { kind: "person", person: by.person }, input: { folder },
      }, ctx);
      const session = await makeWorkspace(things, SessionWorkspace, {
        workspace: made.workspace, name: "Sample session", by: { kind: "person", person: by.person }, input: {},
      }, ctx);
      return { id: made.workspace, session: session.workspace };
    }, context);
    await person(server, { name: "Co-author", in: [session] }, context);
    await page.open("/?app=pi.coding.app");
    if (!await browser.evaluate(`!!document.querySelector('[data-coding-row="${session}"]')`)) {
      await browser.click(`[data-coding-fold="${id}"]`);
    }
    await browser.click(`a[data-coding-row="${session}"]`);
    const commit = 'button[aria-label="Auto-commit"]';
    await browser.wait(`document.querySelector('[data-pane-group-end] ${commit} svg')`);
    const add = await browser.box("[data-pane-group-end] [data-coding-add]");
    const check = await browser.box(commit);
    assert.ok(check.x < add.x && add.x - check.x < 52, "Commit immediately before Add");
    const confirm = `document.body.innerText.includes('Commit and push')`;
    await browser.click(commit);
    await browser.wait(confirm);
    assert.ok(await browser.evaluate(`document.body.innerText.includes('${folder}')`));
    assert.match(await browser.evaluate<string>("document.body.innerText"), /on This device/);
    await browser.escape();
    const editor = '[data-main-foot] [data-message]';
    await browser.wait(`!${confirm}`);
    await browser.click(editor);
    await browser.type(editor, "unfinished draft");
    for (const type of ["rawKeyDown", "keyUp"]) {
      await browser.call("Input.dispatchKeyEvent", { type, key: "G", code: "KeyG", windowsVirtualKeyCode: 71, modifiers: 10 });
    }
    await browser.wait(confirm);
    await browser.escape();
    await browser.wait(`!${confirm}`);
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
    assert.equal(await browser.evaluate(confirm), false);
    await browser.enter();
    await browser.wait(confirm);
    assert.equal(await browser.evaluate(input), "");
    await browser.escape();
    await browser.wait(`!${confirm}`);
    await browser.type(editor, "/comm");
    await browser.wait(`document.body.innerText.includes("Review, commit and push changes")`);
    await browser.enter(); // Accept the suggestion, then click Send.
    await browser.wait(`${input}.trimEnd() === '/commit'`);
    await browser.click("[data-main-foot] [data-composer-send]");
    await browser.wait(confirm);
    assert.equal(await browser.evaluate(input), "");
    await browser.escape();
    await browser.wait(`!${confirm}`);
    // Send's menu is a portal, not a child of the composer. Opening it
    // must not submit; choosing Queue still addresses Pi.
    await browser.type(editor, "/commit ");
    const send = "[data-main-foot] [data-composer-send]";
    const box = await browser.box(send);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await browser.call("Input.dispatchMouseEvent", { type, x: box.x + 5, y: box.y + 5, button: "right", clickCount: 1 });
    }
    await browser.wait("document.querySelector('[data-composer-send-menu]')");
    assert.equal(await browser.evaluate(confirm), false);
    await browser.click('[data-composer-send-as="followUp"]');
    await browser.wait(confirm);
    await browser.escape();
    await browser.wait(`!${confirm}`);
    assert.equal(await browser.evaluate(input), "");

    await browser.click('[data-composer-chat-mode="off"]');
    await browser.type(editor, "/commit ");
    await browser.wait(`!document.querySelector('${editor}[data-popup-open]')`);
    for (const type of ["rawKeyDown", "keyUp"]) {
      await browser.call("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 2 });
    }
    await browser.wait(confirm);
    await browser.escape();
    await browser.wait(`!${confirm}`);
    await browser.click('[data-composer-chat-mode="on"]');

    await browser.size({ ...PHONE, width: 320 });
    await browser.wait(`document.querySelector('[data-standalone-phone-bar] ${commit}')`);
    assert.ok((await browser.box(commit)).width >= 44);
    await browser.click(commit);
    await browser.wait(confirm);
    await browser.escape();
    await browser.wait(`!${confirm}`);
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
    await browser.wait(confirm);
    assert.equal(await browser.evaluate(input), "");
    assert.deepEqual(browser.errors, []);
  } finally {
    await page.close(BACKGROUND_CONTEXT);
    await rm(folder, { recursive: true, force: true });
  }
});
