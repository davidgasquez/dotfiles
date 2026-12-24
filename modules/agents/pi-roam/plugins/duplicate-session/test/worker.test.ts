import assert from "node:assert/strict";
import { it } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  BACKGROUND_CONTEXT, contribute, defineFacet, isChordError, withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { ids, testPlugin } from "@earendil-works/pi-roam/v1/testing";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { duplicate, History, messages } from "../plugin.ts";

it("waits for settings, seeds without readiness, and rejects busy or closing workers", async t => {
  const ctx = withAbortSignal(AbortSignal.timeout(10000), BACKGROUND_CONTEXT);
  const session = ids.session("source");
  let publish!: (value: SessionSettings) => void;
  let ready = 0, busy = false, closing = false;
  const conversation = {
    id: ROOT_CONVERSATION_ID,
    commit: (run: (tx: unknown) => Promise<unknown>) => run({
      doc: async () => ({ items: busy ? [1] : [] }),
      latestEntryId: async () => undefined,
    }),
  };
  const open = {
    get closing() { return closing; },
    ready: async () => { ready++; },
    durable: { conversation: async () => conversation },
  } as unknown as OpenHarness;
  const facet = defineFacet(host => {
    host.serve(SessionHarness, { compose: () => open });
    host.serve(SessionSettings, { compose: rows => rows[0]?.value });
    contribute(host, "test.settings", self => {
      const settings = self.writable<SessionSettings | undefined>(undefined);
      publish = value => settings.set(value);
      self.contribute(SessionSettings, settings);
    });
  });
  const plugin = await testPlugin(import.meta.dirname + "/..", {
    kind: "worker", session, stubs: [{ name: "harness", facet }],
  }, ctx);
  t.after(() => plugin.close(BACKGROUND_CONTEXT));
  await plugin.root(async root => {
    const history = await root.get(History, { session });
    const seed = history.seed({ entries: [] }, root);
    await setImmediate();
    publish({
      known: true, ended: false, main: ROOT_MAIN, model: null,
      location: { machine: ids.thing("machine", Machine), folder: ids.folder("/project") },
      conversations: new Map([[ROOT_MAIN, { location: null, compaction: null }]]),
    });
    await seed;
    assert.equal(ready, 0);
    const snapshot = await history.snapshot({}, root);
    assert.equal(ready, 1);
    assert.equal(snapshot.location, null);
    assert.equal(snapshot.compaction, null);
    busy = true;
    await assert.rejects(history.snapshot({}, root), { code: duplicate.id("busy") });
    busy = false;
    closing = true;
    await assert.rejects(history.seed({ entries: [] }, root), error => {
      assert.ok(isChordError(error, "invalid"));
      assert.deepEqual(error.details, { message: messages.message("unavailable") });
      return true;
    });
  }, ctx, { principal: { kind: "server" } });
  assert.deepEqual(plugin.errors, []);
});
