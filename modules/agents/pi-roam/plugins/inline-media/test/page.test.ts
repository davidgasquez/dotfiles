import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { it } from 'node:test';
import { BACKGROUND_CONTEXT, SIGN_IN_STORAGE, sessionOf, uuidv7, withAbortSignal } from '@earendil-works/pi-roam/v1';
import { makeWorkspace, Things } from '@earendil-works/pi-roam/v1/server';
import { SignIns } from '@earendil-works/pi-roam/v1/server/sign-in';
import { SessionControl, SessionWorkspace } from '@earendil-works/pi-roam/v1/sessions';
import { BROWSER_SKIP, callAnswer, DESKTOP, ids, openPage, owner, person, PHONE, TEST_MODEL_PROVIDER, testModelProvider } from '@earendil-works/pi-roam/v1/testing';

// One second of silent mono PCM at 8 kHz.
function silence() {
  const wav = Buffer.alloc(8044, 128);
  wav.write('RIFF'); wav.writeUInt32LE(8036, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(8000, 40);
  return wav;
}

it('previews attachments and plays saved audio with range access', { skip: BROWSER_SKIP, timeout: 60000 }, async t => {
  const context = withAbortSignal(t.signal, BACKGROUND_CONTEXT);
  const page = await openPage({ plugins: [import.meta.dirname + '/..', TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, context);
  t.after(() => page.close(BACKGROUND_CONTEXT));
  const { server, browser, as } = page;
  const workspace = await server.host.root(async ctx => (await ctx.get(Things, {})).pi({}, ctx), context);
  const path = server.home + '/quiet.wav';
  await writeFile(path, silence());
  const script = [callAnswer('codemode', { code: `return await tools.local__inline_media__show({path:${JSON.stringify(path)}})` }), 'Done'];
  const provider = await testModelProvider(server, { by: as, workspace, script }, context);
  const session = await server.host.root(async ctx => {
    const things = await ctx.get(Things, {});
    const by = { kind: 'person', person: as.person } as const;
    const made = await makeWorkspace(things, SessionWorkspace, {
      workspace, by, name: 'Media', input: { model: { provider, model: ids.model('faux-1'), thinking: 'off' } },
    }, ctx);
    const session = sessionOf(made.workspace);
    const control = await ctx.get(SessionControl, { session });
    await control.send({ text: 'Show audio', requestId: uuidv7(), author: { ...by, name: as.name } }, ctx);
    return session;
  }, context);
  await page.open('/?app=pi.coding.app');
  await browser.click(`[data-coding-row="${session}"]`);
  await browser.wait(`document.querySelector('[data-transcript]')?.innerText.includes('Done')`);
  const audio = `document.querySelector('figure audio')`;
  await browser.wait(`${audio}?.duration === 1`);
  assert.equal(await browser.evaluate(`${audio}.paused`), true);
  assert.equal(await browser.evaluate(`fetch(${audio}.src, {headers: {Range: 'bytes=100-199'}}).then(r => r.status)`), 206);
  await browser.evaluate(`${audio}.currentTime = .5`);
  await browser.wait(`${audio}.currentTime === .5 && !${audio}.seeking`);
  // A stale ticket or decoder failure leaves the path and an explicit retry, not a reload loop.
  await browser.evaluate(`window.oldURL = ${audio}.src; ${audio}.dispatchEvent(new Event('error'))`);
  await browser.click('figure [role="status"] button');
  await browser.wait(`${audio}?.duration === 1 && ${audio}.src !== window.oldURL`);
  await browser.size(PHONE);
  await browser.wait("document.querySelector('[data-main-foot] [data-message]')");
  // Generate a tiny WebM with the browser itself, no codec tools or checked-in fixtures.
  await browser.evaluate(`(async () => {
    const canvas = document.createElement('canvas');
    const pen = canvas.getContext('2d');
    const video = new MediaRecorder(canvas.captureStream(10), { mimeType: 'video/webm' });
    const blob = new Promise(resolve => video.ondataavailable = e => resolve(e.data));
    video.start();
    for (let i = 0; i < 4; ++i) {
      pen.fillRect(0, 0, i * 40, 100);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    video.stop();
    const files = new DataTransfer();
    files.items.add(new File([await blob], 'sample.webm', { type: 'video/webm' }));
    files.items.add(new File([await new Promise(r => canvas.toBlob(r))], 'still.png', { type: 'image/png' }));
    files.items.add(new File([await (await fetch(${audio}.src)).blob()], 'sound.wav', { type: 'audio/wav' }));
    const input = document.querySelector('[data-main-foot] input[type=file]');
    input.files = files.files;
    input.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  const strip = '[data-inline-media-strip]';
  await browser.wait(`document.querySelector('${strip} [aria-label="Preview sample.webm"]')`);
  await browser.click(`${strip} [aria-label="Preview sample.webm"]`);
  const preview = `document.querySelector('dialog[open] video')`;
  await browser.wait(`${preview}?.videoWidth === 300`);
  await browser.evaluate(`window.clip = ${preview}; window.clip.muted = true; window.clip.play()`);
  await browser.escape();
  await browser.wait(`!${preview} && window.clip.paused`);
  await browser.wait(`document.querySelectorAll('${strip} [data-inline-stream]').length === 2`);
  await browser.click('[data-main-foot] [data-composer-send]');
  const sent = '[data-inline-sent-media]';
  await browser.wait(`document.querySelector('${sent} audio')?.duration === 1`);
  await browser.wait(`document.querySelector('${sent} video')?.videoWidth === 300`);
  await browser.wait(`document.querySelector('[data-transcript-user] img')?.naturalWidth === 300`);
  await browser.click(`${sent} [aria-label="Preview still.png"]`);
  await browser.wait("document.querySelector('dialog[open] img')?.naturalWidth === 300");
  await browser.escape();
  await browser.wait("!document.querySelector('dialog[open]')");
  await browser.size(DESKTOP);
  await browser.click('[data-coding-new]');
  const picker = '[data-coding-start-composer] input[type=file]';
  await browser.wait(`document.querySelector('${picker}')`);
  await browser.evaluate(`(async () => {
    const bytes = Uint8Array.from(atob('${silence().toString('base64')}'), c => c.charCodeAt(0));
    const input = document.querySelector('${picker}');
    // Two changes before the first timer runs must keep distinct chip ids.
    for (let i = 0; i < 2; i++) {
      const files = new DataTransfer();
      files.items.add(new File([bytes], 'pending.wav', { type: 'audio/wav' }));
      input.files = files.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
      await Promise.resolve();
    }
  })()`);
  await browser.wait(`document.querySelectorAll('${strip} [aria-label="Preview pending.wav"]').length === 2`);
  await browser.click(`${strip} [aria-label="Preview pending.wav"]`);
  await browser.wait(`document.querySelector('dialog[open] audio')?.duration === 1`);
  await browser.click('dialog[open] button');
  await browser.click(`${strip} [aria-label="Remove pending.wav"]`);
  await browser.wait(`document.querySelectorAll('${strip} [aria-label="Preview pending.wav"]').length === 1`);
  await browser.click(`${strip} [aria-label="Remove pending.wav"]`);
  await browser.wait(`!document.querySelector('${strip}')`);
  await browser.click(`[data-coding-row="${session}"]`);
  await browser.size(PHONE);
  await browser.wait(`document.querySelector('${sent} video')?.videoWidth === 300`);
  assert.ok((await browser.box(`${sent} video`)).width <= PHONE.width);
  // A second reader of the same session has Read but no Send. The gallery
  // must be present even though no SessionComposer mounts for them.
  const reader = await person(server, { name: 'Reader', role: 'viewer', in: [workspace] }, context);
  const issued = await server.host.root(async ctx => (await ctx.get(SignIns, {})).issue({
    person: reader.person, name: reader.name, provider: "test", subject: reader.person, label: "viewer", kind: "browser",
  }, ctx), context);
  const address = await browser.evaluate<string>("location.pathname + location.search");
  await browser.evaluate(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(issued.token)})`);
  await page.open(address);
  await browser.wait(`document.querySelector('[data-transcript-user="person"] ${sent} [data-inline-stream]')`);
  assert.equal(await browser.evaluate("!!document.querySelector('[data-main-foot] [data-message]')"), false);
  assert.deepEqual(browser.errors, []);
  assert.deepEqual(server.errors, []);
});
