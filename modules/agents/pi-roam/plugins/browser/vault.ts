import {
  type Ctx, type FacetHost, PluginError, method, nul, obj, type PiRoamPrincipal, str, ThingId, union,
} from "@earendil-works/pi-roam/v1";
import { admitOwner, OneThing } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { Pairing, SaveToken, tokenFrom } from "./pairing.ts";
import { browser, ChromeTools } from "./plugin.ts";

// This is an opaque Secrets reference, not the Playwright token. It never leaves the server.
const Binding = union([obj({ thing: ThingId, token: str() }), nul()]);
const Selected = browser.document("selected", {
  version: 1, persist: true, checkpointWhen: () => true,
  schema: obj({ current: Binding }), initial: () => ({ current: null }),
});
export const Store = browser.local("pairing-store", {
  version: 1, params: {}, members: {
    current: Binding, save: method(SaveToken), remove: method(obj({})),
  },
});

export function servePairing(host: FacetHost<PiRoamPrincipal>) {
  host.serve(Store, (_, self) => {
    const stored = self.document(Selected);
    const seed = self.get(OneThing, { kind: ChromeTools.name }).thing;
    const secrets = self.get(Secrets, {});
    const current = self.derive([stored, seed], ([{ current }, thing]) => current?.thing === thing ? current : null);
    let writing = false;
    async function change(input: Uint8Array | null, ctx: Ctx<PiRoamPrincipal>) {
      if (writing) throw new PluginError(browser.id("busy"), "A Chrome pairing change is already in progress.");
      const thing = seed.value;
      if (!thing) throw new PluginError(browser.id("not-ready"), "Chrome settings aren't ready yet.");
      writing = true;
      try {
        let token: string | undefined;
        if (input) {
          const parsed = tokenFrom(new TextDecoder().decode(input));
          if (!parsed) throw new PluginError(browser.id("invalid-token"), "Paste the token from the Playwright Extension.");
          const value = new TextEncoder().encode(parsed);
          try { token = await secrets.put({ thing, value }, ctx); }
          finally { value.fill(0); }
        }
        // Publish only after encryption. A fresh binding on replacement also revokes open connections.
        await stored.change(draft => { draft.current = token ? { thing, token } : null; }, ctx);
        await secrets.keepOnly({ thing, tokens: token ? [token] : [] }, ctx);
        return null;
      } finally {
        input?.fill(0);
        writing = false;
      }
    }
    // Reap a put or a retired secret left by an interrupted write.
    self.open(async ctx => {
      const thing = seed.value;
      const binding = stored.value.current;
      if (thing) await secrets.keepOnly({ thing, tokens: binding?.thing === thing ? [binding.token] : [] }, ctx);
    }, () => {});
    return { current, save: ({ value }, ctx) => change(value, ctx), remove: (_, ctx) => change(null, ctx) };
  }, { untraced: true });
  host.serve(Pairing, (_, _principal, _admission, self) => {
    const store = self.get(Store, {});
    return {
      paired: self.derive([store.current], ([binding]) => binding !== null),
      save: (args, ctx) => store.save(args, ctx), remove: (args, ctx) => store.remove(args, ctx),
    };
  }, { admit: admitOwner, untraced: true });
}
