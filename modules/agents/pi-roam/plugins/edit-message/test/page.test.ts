import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, sessionOf, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { ROOT_MAIN, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { BROWSER_SKIP, DESKTOP, PHONE, ids, openPage, owner, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

it("edits an earlier prompt, then edits the inherited first prompt", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const page = await openPage({ plugins: [import.meta.dirname + "/..", TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, ctx);
  const { server, browser, as: by } = page;
  try {
    const workspace = await server.host.root(async root => (await root.get(Things, {})).pi({}, root), ctx);
    const provider = await testModelProvider(server, { by, workspace, script: ["First answer", "Second answer", "Last answer"] }, ctx);
    const session = await server.host.root(async root => {
      const made = await makeWorkspace(await root.get(Things, {}), SessionWorkspace, {
        workspace, name: "Editing", by: { kind: "person", person: by.person },
        input: { model: { provider, model: ids.model("faux-thinking"), thinking: "high" } },
      }, root);
      const session = sessionOf(made.workspace);
      const control = await root.get(SessionControl, { session });
      for (const [index, text] of ["Intro", "Original", "Discarded"].entries()) {
        await control.send({ text, requestId: uuidv7(), author: { kind: "person", person: by.person, name: by.name } }, root);
        for (;;) {
          const result = await control.answer({ entries: 30 }, root);
          if (result.state === "idle" && result.answers.length > index) break;
          await delay(30, undefined, { signal: ctx.abortSignal });
        }
      }
      return session;
    }, ctx);
    await page.open("/?app=pi.coding.app");
    await browser.click(`[data-coding-row="${session}"]`);
    const editor = '[data-message-editor] [data-message]';
    const transcript = 'document.querySelector("[data-transcript]")';
    const draft = "[data-main-foot] [data-message]";
    await browser.type(draft, "Keep this draft");
    await browser.click("[data-edit-message]");
    await browser.wait(`document.querySelector('${editor}')?.textContent === "Intro"`);
    await browser.escape();
    await browser.wait("!document.querySelector('[data-message-editor]')");
    assert.equal(await browser.evaluate(`document.querySelector('${draft}').textContent`), "Keep this draft");
    assert.match(await browser.evaluate<string>(transcript + ".innerText"), /Discarded/);
    async function edit(index: number, original: string, answer: string) {
      const pencil = `document.querySelectorAll('[data-edit-message]')[${index}]`;
      await browser.wait(pencil);
      const id = await browser.evaluate<string>(pencil + '.dataset.editMessage');
      await browser.click(`[data-edit-message="${id}"]`);
      await browser.wait(`document.querySelector('${editor}')?.textContent === '${original}'`);
      await browser.call("Input.insertText", { text: " revised" });
      await browser.click("[data-message-editor] [data-composer-send]");
      await browser.wait(`${transcript}?.innerText.includes('${original} revised') && ${transcript}.innerText.includes('${answer}')`);
    }
    await edit(1, "Original", "Second answer");
    const text = await browser.evaluate<string>(transcript + '.innerText');
    assert.match(text, /Intro/);
    assert.doesNotMatch(text, /Discarded|Last answer/);
    await browser.size(PHONE);
    await browser.wait("document.querySelector('[data-edit-message]')");
    assert.ok((await browser.box("[data-edit-message]")).x > 0);
    await browser.click("[data-edit-message]");
    await browser.wait(`document.querySelector('${editor}')?.textContent === "Intro"`);
    assert.ok((await browser.box(editor)).width < PHONE.width);
    await browser.click("[data-message-editor] button");
    await browser.size(DESKTOP);
    await edit(0, "Intro", "First answer");
    assert.doesNotMatch(await browser.evaluate<string>(transcript + '.innerText'), /Original|Second answer/);
    // The active transcript changed twice without truncating the original conversation.
    const original = await server.host.root(async root => {
      const control = await root.get(SessionControl, { session });
      return control.answer({ conversation: ROOT_MAIN, entries: 30 }, root);
    }, ctx);
    assert.deepEqual(original.answers.map(answer => answer.text), ["First answer", "Second answer", "Last answer"]);
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(BACKGROUND_CONTEXT); }
});
