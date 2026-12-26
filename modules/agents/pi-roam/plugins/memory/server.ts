import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { allow, constant, defineFacet, deny, type SessionId } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { type Format, list, read, search, withIndex } from "./index.ts";
import { threads, withStore } from "./metadata.ts";
import { type List, Memory, type Thread } from "./own.ts";

export default defineFacet(host => {
  host.serve(Memory, (_params, _principal, _admitted, self) => {
    const runtime = self.registry(ServerRuntime);
    function run<T>({ scope, project }: Pick<List, "scope" | "project">, only: SessionId | undefined,
      fn: (db: DatabaseSync, allowed: Map<SessionId, Thread>, format: Format) => T) {
      const dir = join(runtime.value.dataDir, "server");
      const allowed = withStore(join(dir, "store.sqlite"), db => threads(db, { scope, project, session: only }));
      return withIndex(join(dir, "search.sqlite"), (db, format) => fn(db, allowed, format));
    }
    return {
      list: async args => run(args, undefined, (db, allowed) => list(db, allowed, args)),
      search: async args => run(args, args.session, (db, allowed, format) => search(db, allowed, args, format)),
      read: async args => run({}, args.session, (db, allowed, format) => read(db, allowed, args, format)),
    };
  }, {
    admit: (_params, principal) => constant(principal.kind === "worker"
      ? allow({}) : deny("Thread Memory is for session workers only.")),
  });
});
