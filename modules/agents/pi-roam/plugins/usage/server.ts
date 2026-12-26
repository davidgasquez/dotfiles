import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { makeLimits } from "./limits.ts";
import { Feed, History, Limits } from "./plugin.ts";
import { dayOf, serveStore, Store } from "./store.ts";

export default defineFacet(host => {
  serveStore(host);
  host.serve(Feed, (_params, _principal, { session }, self) => {
    const store = self.get(Store, {});
    return { report: ({ lines }, ctx) => store.report({ session, lines }, ctx) };
  }, {
    admit: (_params, principal) => constant(principal.kind === "worker"
      ? allow({ session: principal.session }) : deny("Session workers only")),
  });
  host.serve(History, ({ days }, _principal, _admitted, self) => {
    const store = self.get(Store, {});
    return { rows: self.list("rows", [[store.rows.since, { day: dayOf(new Date(), days) }]]).value };
  }, { admit: admitOwner });

  const read = makeLimits();
  host.serve(Limits, ({ source }, _principal, _admitted, self) => {
    const reading = self.writable(read.cached(source));
    async function refresh(force: boolean, signal?: AbortSignal) {
      const next = await read(source, force);
      if (!signal?.aborted) reading.set(next);
      return null;
    }
    self.onLive(async ctx => { await refresh(false, ctx.abortSignal); });
    return {
      reading: self.derive([reading], ([value]) => value),
      refresh: ({ force }, ctx) => refresh(force, ctx.abortSignal),
    };
  }, { admit: admitOwner });
});
