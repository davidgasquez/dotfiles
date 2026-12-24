import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, sessionOf, uuidv7, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Edits } from "../plugin.ts";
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
    const transcript = 'document.querySelector("[data-transcript]")';
    const draft = "[data-main-foot] [data-message]";
    const field = `document.querySelector('${draft}')`;
    await browser.type(draft, "Keep this draft");
    async function rewind(index: number, original: string) {
      const pencil = `document.querySelectorAll('[data-edit-message]')[${index}]`;
      await browser.wait(pencil);
      const id = await browser.evaluate<string>(pencil + '.dataset.editMessage');
      await browser.click(`[data-edit-message="${id}"]`);
      await browser.wait(`${field}?.textContent === '${original}' && document.activeElement === ${field}`);
      await browser.wait(`${transcript} && !${transcript}.innerText.includes('${original}')`);
    }
    async function send(original: string, answer: string) {
      await browser.call("Input.insertText", { text: " revised" });
      await browser.click("[data-main-foot] [data-composer-send]");
      await browser.wait(`${transcript}?.innerText.includes('${original} revised') && ${transcript}.innerText.includes('${answer}')`);
    }
    const first = "document.querySelector('[data-transcript-user]')";
    await browser.wait(`${first}?.querySelector('[data-edit-message]')`);
    await browser.evaluate(`${first}.dataset.transcriptUser = 'person'`);
    await browser.wait(`!${first}.querySelector('[data-edit-message]')`);
    await browser.evaluate(`${first}.dataset.transcriptUser = 'own'`);
    await browser.wait(`${first}.querySelector('[data-edit-message]')`);
    await rewind(1, "Original");
    await browser.wait(`${transcript}?.innerText.includes("First answer")`);
    assert.doesNotMatch(await browser.evaluate<string>(transcript + '.innerText'), /Original|Second answer|Discarded|Last answer/);
    await send("Original", "Second answer");
    await browser.size(PHONE);
    await browser.wait("document.querySelector('[data-edit-message]')");
    assert.ok((await browser.box("[data-edit-message]")).x > 0);
    await rewind(0, "Intro");
    assert.doesNotMatch(await browser.evaluate<string>(transcript + '.innerText'), /First answer|Original|Second answer/);
    await send("Intro", "First answer");
    // The active transcript changed twice without truncating the original conversation.
    const original = await server.host.root(async root => {
      const control = await root.get(SessionControl, { session });
      return control.answer({ conversation: ROOT_MAIN, entries: 30 }, root);
    }, ctx);
    assert.deepEqual(original.answers.map(answer => answer.text), ["First answer", "Second answer", "Last answer"]);
    // Two tabs may ask before either one has called setMain. Only the
    // first request can fork, even though the source is still main.
    await browser.wait("document.querySelector('[data-edit-message]')");
    const conversation = await browser.evaluate<ConversationKey>(transcript + ".dataset.transcript");
    const entry = await browser.evaluate<number>("Number(document.querySelector('[data-edit-message]').dataset.editMessage)");
    await server.host.root(async root => {
      const service = withTicks(await root.get(Edits, { session, conversation }), "configure");
      assert.ok(service);
      const results = await Promise.allSettled([service.rewind({ entry }, root), service.rewind({ entry }, root)]);
      assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
    }, ctx, { principal: by });
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(BACKGROUND_CONTEXT); }
});
