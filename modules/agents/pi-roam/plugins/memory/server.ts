import { join } from "node:path";
import {
  allow, constant, type Ctx, defineFacet, deny, forbidden, isChordError, PI_WORKSPACE, type PiRoamPrincipal,
  type Reference, type SessionId, withTicks, Workspace, type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MessagesId, MessagesKind } from "@earendil-works/pi-roam/v1/agent-to-agent";
import { RolePersons, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Memory } from "./own.ts";
import { read, search, withIndex } from "./index.ts";

type Context = Ctx<PiRoamPrincipal>;

// Ask Pi's broker as the calling worker. Never trust a list or caller ID from a tool.
async function candidates(session: SessionId, network: MessagesId, ctx: Context, only?: SessionId) {
  const broker = withTicks(await ctx.get(MessagesKind.contract, { workspace: session, thing: network }), "use");
  if (!broker || broker.disabled.value.includes("answer")) throw forbidden("Enable Agent to agent answers first.");
  const ids = new Set<SessionId>();
  let cursor: string | undefined;
  do {
    const page = await broker.list(cursor ? { cursor } : {}, ctx);
    for (const row of page.sessions) {
      if (row.may !== "start" || row.by !== "network" || row.session === session) continue;
      if (!only || row.session === only) ids.add(row.session);
    }
    cursor = page.next;
  } while (cursor && !(only && ids.has(only)));
  return ids;
}

// A private place anywhere above a session excludes it even with an explicitly open inbox.
async function visible(session: SessionId, ids: Set<SessionId>, root: Context) {
  const refs = new Map<WorkspaceId, Reference<typeof Workspace>>();
  for (const id of [session, ...ids]) {
    let next: WorkspaceId | null = id;
    try {
      while (next !== null && !refs.has(next)) {
        const place: Reference<typeof Workspace> = await root.get(Workspace, { workspace: next });
        refs.set(next, place);
        const info = place.info.value;
        next = info.present && !info.private ? info.parent : null;
      }
    } catch (e) { if (!isChordError(e, 'forbidden')) throw e; }
  }
  // Recheck live references synchronously immediately before the bounded SQLite read.
  function shared(id: WorkspaceId): boolean {
    const ref = refs.get(id);
    if (!ref || ref.state.value.kind !== 'live') return false;
    const info = ref.info.value;
    return info.present && !info.private && (info.parent === null || shared(info.parent));
  }
  if (!shared(session)) throw forbidden("Thread Memory is off inside private places.");
  const names = new Map<SessionId, string>();
  for (const id of ids) if (shared(id)) names.set(id, refs.get(id)!.info.value.name);
  return names;
}

export default defineFacet(host => {
  host.serve(Memory, ({ network }, _principal, { session }, self) => {
    const runtime = self.registry(ServerRuntime);
    const people = self.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
    async function run<T>(ctx: Context, only: SessionId | undefined, fn: (names: Map<SessionId,string>, file: string) => T) {
      if (people.value.length !== 1) throw forbidden("Thread Memory requires a single-user Pi.");
      const ids = await candidates(session, network, ctx, only);
      return runtime.value.host.root(async root => {
        const names = await visible(session, ids, root);
        if (people.value.length !== 1) throw forbidden("Thread Memory requires a single-user Pi.");
        return fn(names, join(runtime.value.dataDir, "server", "search.sqlite"));
      }, ctx);
    }
    return {
      list: ({ limit = 10, offset = 0 }, ctx) => run(ctx, undefined, (names, file) => withIndex(file, db => {
        const last = db.prepare("SELECT messageAt FROM messages WHERE session = ? ORDER BY entry DESC LIMIT 1");
        return [...names].map(([session, name]) => ({session, name, at: Number(last.get(session)?.messageAt ?? 0)}))
          .sort((a,b) => b.at - a.at).slice(offset, offset + limit);
      })),
      search: (args, ctx) => run(ctx, args.session, (names, file) => withIndex(file, db => search(db, names, args))),
      read: (args, ctx) => run(ctx, args.session, (names, file) => withIndex(file, db => read(db, names, args))),
    };
  }, {
    admit: (_params, principal) => constant(principal.kind === 'worker'
      ? allow({ session: principal.session }) : deny("Thread Memory is for session workers only.")),
  });
});
