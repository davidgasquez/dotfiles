import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, type WorkspaceId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, DESKTOP, PHONE, TEST_MODEL_PROVIDER, openPage, owner, person, testModelProvider } from "@earendil-works/pi-roam/v1/testing";
import { ASTRA } from "../plugin.ts";

it("keeps Astra recordings through a phone page freeze and supports preview or one-tap send", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const ctx = withAbortSignal(AbortSignal.timeout(55000), BACKGROUND_CONTEXT);
  const plugins = [join(import.meta.dirname, ".."), join(import.meta.dirname, "../../openai"), TEST_MODEL_PROVIDER];
  const page = await openPage({ plugins, as: owner, viewport: DESKTOP }, ctx);
  const { server, browser, as: by } = page;
  try {
    const workspace = await server.host.root(async root => (await root.get(Things, {})).pi({}, root), ctx);
    await testModelProvider(server, { by, workspace, script: ["OK"] }, ctx);
    // Only the picker uses this fixture; send through the offline faux provider below.
    const providers = { "openai-codex": { apiKey: "fixture" } };
    await writeFile(join(server.userRoot, "..", "models.json"), JSON.stringify({ providers }));
    await page.open("/?app=pi.coding.app");
    await browser.click("[data-coding-new]");
    const draft = "[data-coding-start-composer] [data-message]";
    const mic = "[data-coding-start-composer] [data-voice-start]";
    async function select(model: string, composer = "[data-coding-start-composer]") {
      await browser.click(composer + " [data-providers-model-trigger]");
      const option = `document.querySelector('[data-providers-model="${model}"]')`;
      await browser.wait(option);
      await browser.evaluate(`${option}.click()`);
    }
    async function toggle() {
      for (const type of ["rawKeyDown", "keyUp"]) {
        await browser.call("Input.dispatchKeyEvent", { type, key: "m", code: "KeyM", windowsVirtualKeyCode: 77, modifiers: 3 });
      }
    }
    const clip = '[data-mention-type="david.voice.clip"]';
    await select(ASTRA);
    await browser.wait(`document.querySelector('${mic}')`);
    await browser.type(draft, "Test");
    assert.equal((await browser.box(mic + " svg")).width, 16);
    await browser.evaluate(`navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("", "NotAllowedError") }; true`);
    await browser.click(mic);
    await browser.wait('document.body.innerText.includes("Allow microphone access")');
    await browser.evaluate(`window.locks = [];
    navigator.wakeLock.request = async type => {
      const lock = {type, released: false, async release() { this.released = true; }};
      window.locks.push(lock);
      return lock;
    };
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const dest = context.createMediaStreamDestination();
      const osc = context.createOscillator();
      osc.connect(dest); osc.start();
      window.track = dest.stream.getAudioTracks()[0];
      return dest.stream;
    }; true`);
    await browser.click(mic);
    await browser.wait('document.querySelector("[data-voice-stop]")');
    await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
    await browser.wait('window.track.readyState === "ended"');
    assert.equal(await browser.text(draft), "Test");
    assert.equal(await browser.evaluate('locks[0].released'), true);
    await browser.size(PHONE);
    await toggle();
    await browser.wait('document.querySelector("[data-voice-stop]")');
    assert.equal(await browser.evaluate('locks[1].type'), "screen");
    await delay(500);
    // Freeze the document and let the timer advance after reconnecting.
    // Refreshing the model catalog must not tear down the microphone.
    await browser.call("Emulation.setFocusEmulationEnabled", { enabled: false });
    await browser.call("Page.setWebLifecycleState", { state: "frozen" });
    await browser.call("Page.setWebLifecycleState", { state: "active" });
    await browser.call("Emulation.setFocusEmulationEnabled", { enabled: true });
    await browser.wait('!document.hidden && document.querySelector("[role=timer]")?.textContent >= "0:01"');
    assert.equal(await browser.evaluate('locks.length'), 3);
    assert.deepEqual(await browser.evaluate('[track.readyState, locks[1].released, locks[2].released]'), ["live", true, false]);
    await toggle();
    await browser.wait('window.track.readyState === "ended" && locks[2].released');
    await browser.wait(`document.querySelector('${draft} ${clip}')`);
    assert.match(await browser.text(draft), /Test .*Voice 0:0/);
    await select("faux-1");
    await browser.click(draft + " " + clip);
    await browser.wait(`document.querySelector('${draft} ${clip}')?.textContent.includes("■")`);
    await browser.click("[data-coding-start-composer] [data-composer-send]");
    await browser.wait(`document.querySelector('[data-transcript-user] ${clip}')`);
    await browser.wait('document.querySelector("[data-transcript-answer-foot]")');
    const sessionMic = 'document.querySelector("[data-main-foot] [data-voice-start]")';
    assert.equal(await browser.evaluate(`!!${sessionMic}`), false);
    await select(ASTRA, "[data-main-foot]");
    await browser.wait(sessionMic);

    // Send to the local chat, never the real provider. Start with an empty
    // draft, where the normal Send button would be disabled.
    const session = await browser.evaluate<WorkspaceId>('document.querySelector("[data-coding-session]").dataset.codingSession');
    await person(server, { name: "Listener", in: [session] }, ctx);
    await browser.click('[data-main-foot] [data-composer-chat-mode="off"]');
    await browser.wait(`document.querySelector('[data-main-foot] [data-composer-chat-mode="on"]')`);
    const sent = `document.querySelectorAll('[data-transcript-user] ${clip}')`;
    const send = "[data-main-foot] [data-composer-send]";
    const editor = "[data-main-foot] [data-message]";
    await browser.click("[data-main-foot] [data-voice-start]");
    await browser.wait('document.querySelector("[data-main-foot] [data-voice-send]")');
    assert.equal(await browser.evaluate(`[...document.querySelectorAll('${send}')].filter(b => b.checkVisibility()).length`), 1);
    await delay(500);
    const { x, y, width, height } = await browser.box(send);
    await browser.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
    await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await browser.wait(`${sent}.length === 2 && track.readyState === 'ended' && locks[3].released`);
    assert.equal(await browser.text(editor), "");

    // Power saver can refuse a wake lock. Two taps must still send the text
    // and audio together, once, not submit the text while the audio encodes.
    await browser.evaluate('navigator.wakeLock.request = async () => { throw new DOMException("", "NotAllowedError") }; true');
    await browser.type(editor, "Together");
    await browser.click("[data-main-foot] [data-voice-start]");
    await browser.wait('document.querySelector("[data-main-foot] [data-voice-send]")');
    await delay(500);
    await browser.evaluate(`(() => { const button = document.querySelector('${send}'); button.click(); button.click(); })()`);
    await browser.wait(`${sent}.length === 3 && track.readyState === 'ended'`);
    assert.match(await browser.evaluate<string>(`${sent}[2].closest('[data-transcript-user]').textContent`), /Together .*Voice/);
    assert.equal(await browser.evaluate('document.querySelectorAll("[data-transcript-user]").length'), 3);
    assert.equal(await browser.text(editor), "");
    assert.deepEqual(browser.errors, []);
    assert.deepEqual(server.errors, []);
  } finally { await page.close(BACKGROUND_CONTEXT); }
});
