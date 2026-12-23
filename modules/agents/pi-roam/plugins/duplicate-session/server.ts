import { defineFacet, invalid, PluginError, sessionOf, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { duplicate, Duplicates, History, messages } from "./plugin.ts";

export default defineFacet(host => {
  host.serve(Duplicates, (_params, _principal, _admitted, self) => {
    const runtime = self.registry(ServerRuntime);
    return {
      async make({ session }, ctx) {
        const source = await ctx.get(Workspace, { workspace: session });
        const { name, kind, parent } = source.info.value;
        if (kind !== SessionWorkspace.name || !parent) throw invalid("args", "Not a session");
        const place = withTicks(await ctx.get(Workspace, { workspace: parent }), "make");
        if (!place) throw invalid("args", "Cannot create a session here");

        return runtime.value.host.root(async root => {
          const history = await root.get(History, { session });
          const { model, location, entries } = await history.snapshot({}, root);
          // Make as the person, not the server. Never broaden access by inheriting the project's sharing.
          const { workspace } = await place.makeWorkspace({
            kind: SessionWorkspace.name,
            name: `Copy of ${name}`.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "").trimEnd(),
            input: { shared: false, model, ...(location && { location: { kind: "folder", location } }) },
          }, ctx);
          const copy = sessionOf(workspace);
          if (!entries.length) return copy;
          try {
            const destination = await root.get(History, { session: copy });
            await destination.seed({ entries }, root);
          } catch (error) {
            // A lost acknowledgement or a concurrent send is not permission to delete the new session.
            throw new PluginError(duplicate.id("incomplete"), `Could not confirm transfer to ${copy}: ${error}`, {
              message: messages.message("incomplete"),
            });
          }
          return copy;
        }, ctx);
      },
    };
  }, { admit: admitOwner });
});
