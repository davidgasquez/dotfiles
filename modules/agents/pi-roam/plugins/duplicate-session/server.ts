import { defineFacet, forbidden, PluginError, sessionOf, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { admitOwner, callerKey, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { duplicate, Duplicates, History, invalidCopy, messages } from "./plugin.ts";

async function timedDuplicate<T>(signal: AbortSignal | undefined, run: () => Promise<T>) {
  const start = performance.now();
  let success = false;
  try {
    const copy = await run();
    success = true;
    return copy;
  } finally {
    const outcome = success ? "success" : signal?.aborted ? "cancelled" : "error";
    process.stderr.write(`david.duplicate: task=duplicate outcome=${outcome} ms=${Math.round(performance.now() - start)}\n`);
  }
}

export default defineFacet(host => {
  host.serve(Duplicates, (_params, principal, _admitted, self) => {
    const runtime = self.registry(ServerRuntime);
    const caller = callerKey(principal);
    return {
      make: ({ session }, ctx) => timedDuplicate(ctx.abortSignal, async () => {
        const source = await ctx.get(Workspace, { workspace: session });
        const { name, kind, parent, opensWith } = source.info.value;
        if (kind !== SessionWorkspace.name || !parent) throw invalidCopy("notSession");
        const place = withTicks(await ctx.get(Workspace, { workspace: parent }), "make");
        if (!place) throw invalidCopy("cannotCreate");

        // The server bypasses worker admission. Check the person's Read on the session's own agent,
        // including after paging through a potentially long history.
        const access = await ctx.get(SessionAccess, { session, callerKey: caller });
        function requireRead() {
          if (!access.answer.value?.ticks.includes("read")) {
            throw forbidden("No transcript access", { message: messages.message("noRead") });
          }
        }
        requireRead();
        const { model, location, compaction, entries } = await runtime.value.host.root(async root => {
          const history = await root.get(History, { session });
          return history.snapshot({}, root);
        }, ctx);
        requireRead();

        // Make and configure as the person, not the server. Never inherit the project's sharing.
        const { workspace } = await place.makeWorkspace({
          kind: SessionWorkspace.name,
          name: `Copy of ${name}`.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "").trimEnd(),
          input: {
            shared: false, model,
            location: location === null ? null : { kind: "folder", location },
            opensWith: opensWith?.kind === "view" ? opensWith.view : null,
          },
        }, ctx);
        const copy = sessionOf(workspace);
        try {
          if (location === null || compaction !== undefined) {
            const destination = await ctx.get(SessionAccess, { session: copy, callerKey: caller });
            const thing = destination.answer.value?.agentThing;
            const agent = thing && withTicks(await ctx.get(AgentKind.contract, { workspace, thing }), "configure");
            if (!agent) throw forbidden("Cannot configure the new session");
            // At creation, null requests scratch (not the parent's folder). Only a move
            // to null means nowhere. Do this before opening the worker, even for an empty copy.
            if (location === null) await agent.moveLocation({ location: null }, ctx);
            if (compaction !== undefined) await agent.setCompaction({ conversation: ROOT_MAIN, compaction }, ctx);
          }
          // SessionWorkspace's make input takes a view ID only. Apps are workspace choices.
          if (opensWith?.kind === "app") {
            const target = withTicks(await ctx.get(Workspace, { workspace }), "rename");
            if (!target) throw forbidden("Cannot set the new session’s opening app");
            await target.setOpensWith({ opensWith }, ctx);
          }
          if (entries.length) {
            await runtime.value.host.root(async root => {
              const destination = await root.get(History, { session: copy });
              await destination.seed({ entries }, root);
            }, ctx);
          }
        } catch (error) {
          // A lost acknowledgement or a concurrent send is not permission to delete the new session.
          throw new PluginError(duplicate.id("incomplete"), `Could not confirm transfer to ${copy}: ${error}`, {
            message: messages.message("incomplete"),
          });
        }
        return copy;
      }),
    };
  }, { admit: admitOwner });
});
