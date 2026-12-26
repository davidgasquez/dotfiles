import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, sessionOf, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, PHONE, ids, openPage, owner, person, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

it("predicts in a real composer without changing chat or an existing draft", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const context = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const page = await openPage({
    plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER, ...(process.env.TEST_FAST ? [process.env.TEST_FAST] : []),
      ...(process.env.TEST_THEME ? [process.env.TEST_THEME] : [])],
    as: owner, viewport: DESKTOP, colorScheme: "dark",
  }, context);
  const { server, browser, as: by } = page;
  const editor = '[data-main-foot] [data-message]';
  const field = 'document.querySelector("' + editor + '")';
  const draft = () => browser.evaluate<string>(field + ".textContent");
  const ghost = () => browser.evaluate<string | undefined>(field + ".dataset.nextPrompt");
  const prediction = "run the tests";
  async function eraseDraft() {
    await browser.call("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    for (const type of ["rawKeyDown", "keyUp"]) {
      await browser.call("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    }
    assert.equal(await draft(), "");
  }
  try {
    const workspace = await server.host.root(async ctx => (await ctx.get(Things, {})).pi({}, ctx), context);
    // Faux selects by number of assistant messages. Prediction requests have none.
    const provider = await testModelProvider(server, { by, workspace, script: [prediction, "The patch is ready."] }, context);
    await server.host.root(async ctx => {
      const made = await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, {
        workspace, name: "Example", by: { kind: "person", person: by.person },
        input: { model: { provider, model: ids.model("faux-thinking"), thinking: "high" } },
      }, ctx);
      await person(server, { name: "Teammate", in: [made.workspace] }, context);
      const control = await ctx.get(SessionControl, { session: sessionOf(made.workspace) });
      async function reply(text: string, count: number) {
        await control.send({ text, requestId: uuidv7(), author: { kind: "person", person: by.person, name: by.name } }, ctx);
        for (;;) {
          const result = await control.answer({ entries: 30 }, ctx);
          if (result.state === "idle" && result.answers.length >= count) break;
          await delay(30, undefined, { signal: context.abortSignal });
        }
      }
      await reply("where should we start?", 1);
      // No page has opened the conversation. The worker must already have predicted.
      await delay(650);
      await page.open("/?app=pi.coding.app");
      await browser.click('[data-coding-row="' + made.workspace + '"]');
      await browser.wait(field);
      await visible();
      await browser.click(editor);
      // Toggle Chat Mode with its keyboard command, not the switch.
      const toggleChat = () => browser.call("Input.dispatchKeyEvent", {
        type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 10,
      });
      await browser.wait("document.querySelector('[data-composer-chat-mode=off]')");
      await toggleChat();
      await browser.wait("document.querySelector('[data-composer-chat-mode=on]')");
      await browser.wait("!" + field + ".dataset.nextPrompt");
      assert.equal(await ghost(), undefined);
      await toggleChat();
      await browser.wait("document.querySelector('[data-composer-chat-mode=off]')");
      await reply("fix it", 2);
      async function visible() {
        for (let n = 0; n < 50 && !(await ghost()); n++) await delay(50);
        assert.equal(await ghost(), prediction);
        const box = await browser.box(editor);
        const arrow = await browser.box("[data-next-accept]");
        assert.ok(arrow.x >= box.x + box.width - 70 && arrow.x + arrow.width <= box.x + box.width + 1);
        assert.ok(arrow.y >= box.y - 1 && arrow.y + arrow.height <= box.y + box.height + 1);
        assert.ok((await browser.evaluate<string>("getComputedStyle(" + field + ", '::before').content")).includes(prediction));
      }
      await visible();
      assert.equal(await browser.evaluate("document.querySelector('[data-next-accept]').textContent"), "Tab");
      assert.equal(await draft(), "");
      await browser.click(editor);
      await browser.enter();
      assert.equal(await draft(), "");
      // While an IME is composing, the editor value can still be empty.
      await browser.call("Input.imeSetComposition", { text: "あ", selectionStart: 1, selectionEnd: 1 });
      assert.equal(await browser.evaluate("document.querySelector('[data-next-accept]')?.getClientRects().length ?? 0"), 0);
      await browser.call("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
      await visible();
      // WebKit can deliver the final IME key with only keyCode 229 marking it.
      for (const key of ["Tab", "ArrowRight", "Escape"]) {
        assert.equal(await browser.evaluate(`${field}.dispatchEvent(new KeyboardEvent("keydown", {
          key: "${key}", keyCode: 229, isComposing: false, bubbles: true, cancelable: true
        }))`), true, key);
        assert.equal(await draft(), "");
        assert.equal(await ghost(), prediction);
      }
      // Clearing a draft restores the hint, but Escape retires it for this answer.
      await browser.call("Input.insertText", { text: "my own idea" });
      assert.equal(await ghost(), undefined);
      assert.equal(await browser.evaluate("document.querySelector('[data-next-accept]') === null"), true);
      await browser.escape(); // Hidden while typing: leave the suggestion alone.
      await eraseDraft();
      await visible();
      await browser.escape();
      assert.equal(await ghost(), undefined);
      await browser.call("Input.insertText", { text: "another idea" });
      await eraseDraft();
      assert.equal(await ghost(), undefined);
      await browser.type(editor, "try again");
      await browser.enter();
      await visible();
      await browser.call("Input.insertText", {text: "mine"});
      assert.equal(await draft(), "mine");
      assert.equal(await ghost(), undefined);
      await browser.enter();
      assert.equal(await ghost(), undefined, "sending must not restore the previous hint");
      await visible();
      // A suffix follows a matching prefix locally. Right Arrow inside the
      // draft still moves the caret; at the end it completes the word exactly.
      const move = (key: string, code: number) => browser.call("Input.dispatchKeyEvent", {
        type: "keyDown", key, code: key, windowsVirtualKeyCode: code,
      });
      await browser.call("Input.insertText", { text: "Ru" });
      await browser.wait(field + ".dataset.nextPrompt === 'n the tests'");
      assert.ok((await browser.evaluate<string>("getComputedStyle(" + field + ", '::after').content")).includes("n the tests"));
      await browser.call("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
      await browser.wait("!" + field + ".dataset.nextPrompt");
      await move("ArrowRight", 39);
      await browser.wait(field + ".dataset.nextPrompt === 'n the tests'");
      await move("ArrowLeft", 37);
      await browser.wait("!" + field + ".dataset.nextPrompt");
      await move("ArrowRight", 39);
      assert.equal(await draft(), "Ru");
      await browser.wait(field + ".dataset.nextPrompt === 'n the tests'");
      await move("ArrowRight", 39);
      assert.equal(await draft(), "Run the tests");
      assert.equal((await control.answer({ entries: 30 }, ctx)).answers.length, 4);
      await reply("next step?", 5);
      await delay(500);
      assert.equal(await ghost(), undefined);
      assert.equal(await draft(), "Run the tests");
      // Changing sessions never seeds an old answer or transfers the previous draft.
      const other = await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, {
        workspace, name: "Other", by: { kind: "person", person: by.person },
        input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
      }, ctx);
      const otherControl = await ctx.get(SessionControl, { session: sessionOf(other.workspace) });
      // Finish another thread while this one has a draft, then switch to it.
      await otherControl.send({ text: "new patch", requestId: uuidv7(),
        author: { kind: "person", person: by.person, name: by.name } }, ctx);
      while ((await otherControl.answer({ entries: 10 }, ctx)).answers.length === 0)
        await delay(25, undefined, { signal: context.abortSignal });
      await delay(600);
      assert.equal(await draft(), "Run the tests");
      assert.equal(await ghost(), undefined);
      await browser.click('[data-coding-row="' + other.workspace + '"]');
      await browser.wait('document.querySelector(\'[data-coding-session="' + other.workspace + '"] [data-message]\')');
      assert.equal(await draft(), "");
      await visible();
      // Freeze the real Chrome page before the next reply; its composer can't
      // process pending/ready notifications while the session worker runs.
      await browser.click(editor);
      await browser.escape();
      assert.equal(await ghost(), undefined);
      await browser.call("Page.setWebLifecycleState", { state: "frozen" });
      try {
        await otherControl.send({ text: "what else?", requestId: uuidv7(),
          author: { kind: "person", person: by.person, name: by.name } }, ctx);
        while ((await otherControl.answer({ entries: 10 }, ctx)).answers.length < 2)
          await delay(25, undefined, { signal: context.abortSignal });
        await delay(400);
      } finally {
        await browser.call("Page.setWebLifecycleState", { state: "active" });
      }
      await visible();
      await browser.click('[data-coding-row="' + made.workspace + '"]');
      await browser.wait('document.querySelector(\'[data-coding-session="' + made.workspace + '"] [data-message]\')');
      assert.equal(await draft(), "Run the tests");
      // Tab accepts only a visible suggestion. The next Tab is regular focus navigation.
      await browser.click(editor);
      await browser.call("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
      await browser.call("Input.insertText", {text: "review this too"});
      await browser.enter();
      await visible();
      async function tab() {
        for (const type of ["rawKeyDown", "keyUp"]) {
          await browser.call("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        }
      }
      await browser.call("Input.insertText", { text: "run " });
      await browser.wait(field + ".dataset.nextPrompt === 'the tests'");
      await tab();
      assert.equal(await draft(), prediction);
      assert.equal(await ghost(), undefined);
      assert.equal(await browser.evaluate("document.activeElement === " + field), true);
      assert.equal((await control.answer({ entries: 30 }, ctx)).answers.length, 6);
      await eraseDraft();
      assert.equal(await ghost(), undefined, "an accepted suggestion stays dismissed");
      await tab();
      assert.equal(await browser.evaluate("document.activeElement === " + field), false);
      await browser.size(PHONE);
      await browser.click(editor);
      await browser.call("Input.insertText", {text: "check once more"});
      await browser.click("[data-composer-send]");
      await visible();
      // An already visible suggestion must follow a change of primary pointer.
      await browser.size(DESKTOP);
      await browser.wait(`document.querySelector('[data-next-accept]')?.textContent === 'Tab'`);
      await browser.size(PHONE);
      await browser.wait(`document.querySelector('[data-next-accept]')?.textContent === '→'`);
      await visible();
      await browser.click(editor);
      await browser.call("Input.insertText", { text: "maybe" });
      await eraseDraft();
      await visible();
      await browser.call("Input.insertText", { text: "run" });
      await browser.wait(field + ".dataset.nextPrompt === ' the tests'");
      await browser.click("[data-next-accept]");
      assert.equal(await draft(), prediction);
      await browser.call("Input.insertText", { text: " again" });
      await browser.click("[data-composer-send]");
      await visible();
      await browser.click("[data-next-accept]");
      assert.equal(await draft(), prediction);
    }, context);
    assert.deepEqual(browser.errors, []);
  } catch (error) {
    console.log("page", (await browser.evaluate<string>("document.body.innerText")).slice(-350), browser.errors.slice(-3));
    console.log("worker", server.errors.slice(-2));
    throw error;
  } finally { await page.close(BACKGROUND_CONTEXT); }
});

it("offers Autorename immediately below Rename and retitles an existing session without opening it", { skip: BROWSER_SKIP }, async () => {
  const context = withAbortSignal(AbortSignal.timeout(45000), BACKGROUND_CONTEXT);
  const page = await openPage({ plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, context);
  const { browser, server, as: by } = page;
  try {
    const title = "Títulos automáticos para mensajes de voz en Pi Roam";
    const { session, empty } = await server.host.root(async ctx => {
      const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
      const provider = await testModelProvider(server, { by, workspace, script: [title] }, context);
      const made = await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, {
        workspace, name: "My old title", by: { kind: "person", person: by.person },
        input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
      }, ctx);
      const control = await ctx.get(SessionControl, { session: sessionOf(made.workspace) });
      // No prose, like an input containing only mention chips: use the first reply.
      await control.send({ text: "...", requestId: uuidv7(),
        author: { kind: "person", person: by.person, name: by.name } }, ctx);
      while (!(await control.answer({ entries: 10 }, ctx)).answers.length)
        await delay(30, undefined, { signal: context.abortSignal });
      const empty = await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, {
        workspace, name: "Empty session", by: { kind: "person", person: by.person },
        input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
      }, ctx);
      return { session: made.workspace, empty: empty.workspace };
    }, context);
    await page.open("/?app=pi.coding.app");
    const row = `document.querySelector('[data-coding-row="${session}"]')`;
    await browser.wait(`${row}?.innerText.includes('My old title')`);
    await browser.evaluate(`document.querySelector('[data-coding-item="${session}"] [data-coding-more]').click()`);
    const action = '[data-coding-action="david.next-prompt.autorename"]';
    await browser.wait(`document.querySelector('${action}')`);
    const actions = await browser.evaluate<string[]>(`Array.from(document.querySelectorAll('[data-coding-action]'), el => el.dataset.codingAction)`);
    assert.equal(actions[actions.indexOf('pi.coding.rename') + 1], 'david.next-prompt.autorename');
    await browser.click(action);
    await browser.wait(`!document.querySelector('${action}')`);
    await browser.wait(`${row}?.innerText.includes('${title}')`);
    await browser.evaluate(`document.querySelector('[data-coding-item="${empty}"] [data-coding-more]').click()`);
    await browser.wait(`document.querySelector('${action}')`);
    await browser.click(action);
    await browser.wait(`!document.querySelector('${action}')`);
    await browser.wait("document.querySelector('[data-autorename-error]')?.innerText.includes('no opening message')");
    assert.ok(await browser.evaluate(`document.querySelector('[data-coding-row="${empty}"]').innerText.includes('Empty session')`));
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } catch (error) {
    console.log(await browser.evaluate("document.body.innerText"), browser.errors, server.errors);
    throw error;
  } finally { await page.close(BACKGROUND_CONTEXT); }
});
