import { contribute, defineFacet, Me, sessionOf, Translations, until } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { LayersIcon } from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions, type RailAction } from "@earendil-works/pi-roam/v1/web/coding";
import { duplicate, Duplicates, messages } from "./plugin.ts";

export default defineFacet((host, facet) => {
  facet.contribute(Translations, messages.translations);
  contribute(host, duplicate.id("menu"), self => {
    const me = self.get(Me, {}).me;
    const actions = self.writable<readonly RailAction[]>([]);
    self.contribute(CodingRailActions, actions);
    self.onLive(async ctx => {
      for (;;) {
        await until(me, value => value.kind === "person" && value.owner, ctx);
        const copies = await ctx.get(Duplicates, {});
        actions.set([{
          id: duplicate.id("session"), title: messages.message("duplicate"), icon: LayersIcon, order: 16,
          appliesTo: row => row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name && row.presence.kind === "present",
          async run(row, context, links) {
            const workspace = await copies.make({ session: sessionOf(row.workspace) }, context);
            links.open({ kind: "workspace", workspace });
          },
        }]);
        await until(me, value => value.kind !== "person" || !value.owner, ctx);
        actions.set([]);
        copies.release();
      }
    });
  });
});
