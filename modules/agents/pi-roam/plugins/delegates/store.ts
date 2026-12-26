import {
  arr,
  type FacetHost,
  int,
  method,
  nul,
  obj,
  opt,
  type PiRoamPrincipal,
  SessionId,
  str,
  union,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { delegates, Submission } from "./plugin.ts";

// A launch reserves its request key before creation. If Pi exits between creation and binding,
// refuse the ambiguous retry rather than launching a second session. No prompt or reply is copied.
const Request = { key: str(), project: WorkspaceId, fingerprint: str() };
const Launches = delegates.table("launches", {
  version: 1,
  columns: { ...Request, session: opt(SessionId) },
  key: ["key"],
});
const Session = { session: SessionId, project: WorkspaceId, latest: int() };
const Sessions = delegates.table("sessions", { version: 1, columns: Session, key: ["session"] });
export const Store = delegates.local("store", {
  version: 1,
  params: {},
  members: {
    reserve: method(obj(Request), union([nul(), obj({ ...Request, session: opt(SessionId) })])),
    bind: method(obj({ key: str(), session: SessionId })),
    known: method(obj({ sessions: arr(SessionId) }), arr(obj(Session))),
    record: method(obj({ session: SessionId, submission: Submission })),
  },
});

export function serveStore(host: FacetHost<PiRoamPrincipal>) {
  host.serve(Store, (_params, self) => {
    const launches = self.table(Launches);
    const sessions = self.table(Sessions);
    return {
      reserve: (request, ctx) =>
        self.tx(async tx => {
          const existing = await tx.get(launches, { key: request.key });
          if (existing) return existing;
          tx.put(launches, request);
          return null;
        }, ctx),
      bind: ({ key, session }, ctx) =>
        self.tx(async tx => {
          const launch = await tx.get(launches, { key });
          if (!launch || launch.session) throw new Error("Launch already bound or missing");
          tx.put(launches, { ...launch, session });
          tx.put(sessions, { session, project: launch.project, latest: 0 });
          return null;
        }, ctx),
      known: ({ sessions: ids }, ctx) =>
        self.tx(async tx => {
          const result = [];
          for (const session of ids) {
            const row = await tx.get(sessions, { session });
            if (row) result.push(row);
          }
          return result;
        }, ctx),
      record: ({ session, submission }, ctx) =>
        self.tx(async tx => {
          const row = await tx.get(sessions, { session });
          if (row && row.latest < submission) tx.put(sessions, { ...row, latest: submission });
          return null;
        }, ctx),
    };
  });
}
