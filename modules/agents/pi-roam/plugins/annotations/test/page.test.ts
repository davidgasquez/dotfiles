import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, PHONE, ids, openPage, owner, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

it("appends selected passages and notes without sending or replacing the draft", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const page = await openPage({ plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, ctx);
  const { server, browser, as: by } = page;
  try {
    const workspace = await server.host.root(async root => (await root.get(Things, {})).pi({}, root), ctx);
    const provider = await testModelProvider(server, { by, workspace, script: ["Try ten teams with weekly reports.", "Done."] }, ctx);
    const made = await server.host.root(async root => makeWorkspace(await root.get(Things, {}), SessionWorkspace, {
      workspace, name: "Notes", by: { kind: "person", person: by.person },
      input: { model: { provider, model: ids.model("faux-thinking"), thinking: "high" } },
    }, root), ctx);
    const draft = "[data-main-foot] [data-message]";
    const input = "[data-annotation] textarea";
    await page.open("/?app=pi.coding.app");
    await browser.click(`[data-coding-row="${made.workspace}"]`);
    await browser.type(draft, "Suggest a plan");
    await browser.enter();
    await browser.wait("document.querySelector('[data-transcript-answer-foot]')");
    await browser.type(draft, "My feedback");

    async function select(phrase: string) {
      const before = await browser.box(draft);
      const { x, y, right, height } = await browser.evaluate<DOMRect>(`(() => {
        const nodes = document.createTreeWalker(document.querySelector('[data-transcript-markdown]'), NodeFilter.SHOW_TEXT);
        while (nodes.nextNode()) {
          const at = nodes.currentNode.data.indexOf('${phrase}');
          if (at < 0) continue;
          const range = new Range();
          range.setStart(nodes.currentNode, at);
          range.setEnd(nodes.currentNode, at + ${phrase.length});
          return range.getBoundingClientRect().toJSON();
        }
      })()`);
      for (const [type, left] of [["mousePressed", x + 1], ["mouseMoved", right - 1], ["mouseReleased", right - 1]]) {
        await browser.call("Input.dispatchMouseEvent", { type, x: left, y: y + height / 2, button: "left", clickCount: 1, buttons: type === "mouseReleased" ? 0 : 1 });
      }
      await browser.settled(input);
      assert.deepEqual(await browser.box(draft), before, "opening a note must not move the composer");
      assert.equal(await browser.evaluate("getSelection().toString()"), phrase);
    }
    async function shortcut(key: string) {
      const code = `Key${key}`;
      for (const type of ["rawKeyDown", "keyUp"]) {
        await browser.call("Input.dispatchKeyEvent", { type, key: key.toLowerCase(), code, windowsVirtualKeyCode: key.charCodeAt(0), modifiers: 2 });
      }
    }
    await select("ten teams");
    await select("weekly reports"); // Replace a selection without closing the note first.
    await browser.escape();
    await browser.wait(`!document.querySelector('${input}')`);
    // Neither Shift nor a press outside the answer starts a selection.
    await browser.evaluate(`{
      const pane = document.querySelector("[data-attach-drop]");
      pane.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
      for (const type of ["pointerdown", "pointerup"]) pane.dispatchEvent(new PointerEvent(type, { bubbles: true }));
    }`);
    await browser.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
    assert.equal(await browser.evaluate(`!!document.querySelector('${input}')`), false);
    await browser.evaluate("getSelection().removeAllRanges()");
    await select("ten teams");
    assert.equal(await browser.evaluate("document.queryCommandEnabled('copy')"), true);
    await shortcut("C");
    await browser.click(input);
    await shortcut("V");
    assert.equal(await browser.evaluate("document.activeElement.value"), "ten teams");
    await browser.escape();
    await browser.wait(`!document.querySelector('${input}')`);
    assert.equal(await browser.text(draft), "My feedback");
    for (const [phrase, text] of [["ten teams", "Start with five."], ["weekly reports", "Make it monthly."]]) {
      await select(phrase);
      const first = { key: text[0], code: `Key${text[0]}`, windowsVirtualKeyCode: text.charCodeAt(0), modifiers: 8 };
      await browser.call("Input.dispatchKeyEvent", { type: "keyDown", ...first, text: text[0] });
      await browser.call("Input.dispatchKeyEvent", { type: "keyUp", ...first });
      assert.equal(await browser.evaluate("document.activeElement.value"), text[0]);
      await browser.call("Input.insertText", { text: text.slice(1) });
      if (phrase === "ten teams") {
        await browser.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
          key: "Enter", keyCode: 229, bubbles: true
        }))`);
        assert.equal(await browser.evaluate("document.activeElement.value"), text);
        const shift = { key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 };
        const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
        await browser.call("Input.dispatchKeyEvent", { ...shift, type: "rawKeyDown", modifiers: 8 });
        await browser.call("Input.dispatchKeyEvent", { ...enter, type: "keyDown", modifiers: 8, text: "\r" });
        await browser.call("Input.dispatchKeyEvent", { ...enter, type: "keyUp", modifiers: 8 });
        await browser.call("Input.dispatchKeyEvent", { ...shift, type: "keyUp" });
        await browser.call("Input.insertText", { text: "Then expand." });
        assert.equal(await browser.evaluate("document.activeElement.value"), "Start with five.\nThen expand.");
        assert.equal(await browser.text(draft), "My feedback");
      }
      await browser.enter();
      await browser.wait(`!document.querySelector('${input}')`);
    }
    const message = await browser.evaluate<string>(`document.querySelector('${draft}').innerText`);
    assert.match(message, /My feedback.*ten teams.*Start with five\.\nThen expand\..*weekly reports.*Make it monthly\./s);
    assert.equal(await browser.evaluate("document.querySelectorAll('[data-transcript-user]').length"), 1);
    await browser.click("[data-main-foot] [data-composer-send]");
    await browser.wait("document.querySelectorAll('[data-transcript-quoted]').length === 2");
    assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('[data-transcript-quoted]')].map(e => e.textContent)"), ["ten teams", "weekly reports"]);
    await browser.size(PHONE);
    await browser.wait("document.querySelectorAll('[data-transcript-answer-foot]').length === 2");
    await browser.evaluate(`document.querySelector('[data-transcript-markdown]').scrollIntoView({block:'center'})`);
    await select("ten teams");
    await browser.evaluate(`document.body.dispatchEvent(new KeyboardEvent("keydown", {key:"Dead", bubbles:true}))`);
    await browser.wait(`document.activeElement === document.querySelector('${input}')`);
    await browser.evaluate(`document.querySelector('[data-transcript-markdown]').style.display = 'none'`);
    await browser.wait(`!document.querySelector('${input}')`);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(BACKGROUND_CONTEXT); }
});
