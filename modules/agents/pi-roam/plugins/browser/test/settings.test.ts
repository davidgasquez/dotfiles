import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { BROWSER_SKIP, DESKTOP, openPage, owner, person, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { Pairing, pairingProblem, tokenFrom } from "../pairing.ts";
import { ChromeTools } from "../plugin.ts";
import { Store } from "../vault.ts";

test("accept just the Playwright token or its copied line", () => {
  const token = randomBytes(32).toString("base64url");
  assert.equal(tokenFrom(token), token);
  assert.equal(tokenFrom(` PLAYWRIGHT_MCP_EXTENSION_TOKEN=${token}\n`), token);
  for (const bad of ["", token.slice(1), `other=${token}`, `${token}\nmore`, `${token}=`]) assert.equal(tokenFrom(bad), undefined);
});

test("Chrome settings distinguish loading from failed or unavailable holds without echoing secrets", () => {
  const secret = `PLAYWRIGHT_MCP_EXTENSION_TOKEN=${randomBytes(32).toString("base64url")}`;
  for (const source of ["workspace", "pairing"] as const) {
    assert.equal(pairingProblem(source, { kind: "loading" }), undefined);
    assert.equal(pairingProblem(source, { kind: "failed", error: secret }), `${source}Failed`);
    assert.equal(pairingProblem(source, { kind: "unavailable", why: secret }), "unavailable");
    assert.equal(pairingProblem(source, { kind: "unavailable", why: undefined }), "unavailable");
  }
});

test("owner can save, reload, replace and forget an encrypted Chrome token", { skip: BROWSER_SKIP }, async t => {
  const page = await openPage({ plugins: [import.meta.dirname + "/.."], as: owner, viewport: DESKTOP }, ctx);
  t.after(() => page.close(ctx));
  const { server, browser } = page;
  const thing = await server.host.root(async c => (await c.get(OneThing, { kind: ChromeTools.name })).thing.value, ctx);
  const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
  const path = `/w/${pi}/t/${thing}/settings`;
  const input = '[data-chrome-token][type="password"]';
  const selected = () => server.host.root(async c => (await c.get(Store, {})).current.value, ctx);
  const first = randomBytes(32).toString("base64url");
  await page.open(path);
  await browser.type(input, `PLAYWRIGHT_MCP_EXTENSION_TOKEN=${first}`);
  await browser.click("[data-chrome-save]");
  await browser.wait(`document.querySelector('[data-chrome-remove]')`);
  const binding = await selected();
  assert.ok(binding && binding.thing === thing && binding.token !== first);
  await server.host.root(async c => {
    await withSecret(await c.get(Secrets, {}), binding, bytes => assert.equal(new TextDecoder().decode(bytes), first), c);
  }, ctx);
  await page.open(path);
  await browser.wait(`document.querySelector('[data-chrome-remove]')`);
  assert.equal(await browser.evaluate(`document.querySelector('${input}').value`), "");
  await browser.type(input, randomBytes(32).toString("base64url"));
  await browser.click("[data-chrome-save]");
  await browser.wait(`document.querySelector('[data-chrome-remove]:not(:disabled)')`);
  const replacement = await selected();
  assert.ok(replacement && replacement.token !== binding.token);
  await browser.click("[data-chrome-remove]");
  await browser.wait(`!document.querySelector('[data-chrome-remove]')`);
  assert.equal(await selected(), null);
  await server.host.root(async c => {
    const secrets = await c.get(Secrets, {});
    await assert.rejects(secrets.get(binding, c));
    await assert.rejects(secrets.get(replacement, c));
  }, ctx);
});

test("pairing is owner-only and a malformed replacement cannot clear a saved token", async t => {
  const server = await testServer({ plugins: [import.meta.dirname + "/.."] }, ctx);
  t.after(() => server.close(ctx));
  await server.host.root(async c => {
    const vault = (await c.get(OneThing, { kind: FileVaultKind.name })).thing;
    await until(vault, id => id !== "", within("file vault", c));
  }, ctx);
  const guest = await server.client(await person(server, { name: "Guest" }, ctx), ctx);
  await assert.rejects(guest.root(c => c.get(Pairing, {}), ctx), /owner|denied|forbidden/i);
  const client = await server.client(await owner(server, ctx), ctx);
  await client.root(async c => {
    const pairing = await c.get(Pairing, {});
    assert.equal(pairing.paired.value, false);
    await pairing.save({ value: new TextEncoder().encode(randomBytes(32).toString("base64url")) }, c);
    await assert.rejects(pairing.save({ value: new Uint8Array([0]) }, c), /Paste the token/);
    assert.equal(pairing.paired.value, true);
    await pairing.remove({}, c);
  }, ctx);
});
