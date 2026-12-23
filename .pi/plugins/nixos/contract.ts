import {
  admin,
  arr,
  bool,
  Server,
  type IdOf,
  int,
  method,
  obj,
  oneOf,
  opt,
  participant,
  SessionId,
  str,
  unknown,
} from "@earendil-works/pi-roam/v1";
import { ACTIONS } from "./actions-types.ts";
import { FleetReport, RemoteHost } from "./fleet-types.ts";
import { Recommendation, Suggestion } from "./inbox-types.ts";
import { messages, nixos } from "./plugin.ts";

export const DashboardView = nixos.view("dashboard");
const Id = str({ min: 1, max: 128 });
const Action = oneOf(...ACTIONS);
const Machine = oneOf("helix", "zephyr", "tau");
export const RunRecord = obj({
  id: Id,
  action: Action,
  started: int(),
  target: Machine,
  session: opt(SessionId),
  recommendation: opt(Id),
  error: opt(str({ max: 300 })),
});
export const Book = obj({ runs: arr(RunRecord), items: arr(Recommendation) });

// No make declaration: only the server creates the single dashboard, never a global New item.
export const DashboardKind = nixos.thing("dashboard", {
  version: 1,
  methods: {
    snapshot: method(obj({ refresh: bool() }), unknown()),
    inspect: method(obj({ target: RemoteHost }), FleetReport),
    start: method(
      obj({
        action: Action,
        target: Machine,
        detail: str({ max: 4000 }),
        recommendation: opt(Id),
        requestId: Id,
      }),
      SessionId,
    ),
    change: method(
      obj({
        id: Id,
        status: oneOf("accepted", "dismissed", "resolved", "snoozed", "suggested"),
      }),
    ),
    suggestions: method(obj({}), obj({ items: arr(Recommendation) })),
    suggest: method(Suggestion, Recommendation),
    resolve: method(obj({ id: Id }), Recommendation),
  },
  ticks: {
    read: { label: messages.message("read"), atLeast: admin, for: "people", gives: ["snapshot"] },
    manage: {
      label: messages.message("manage"),
      atLeast: admin,
      for: "people",
      gives: ["read", "start", "change", "inspect"],
    },
    propose: {
      label: messages.message("suggest"),
      atLeast: participant,
      for: "agents",
      gives: ["suggest", "suggestions", "resolve"],
    },
  },
});

export type DashboardId = IdOf<typeof DashboardKind>;
export const DashboardId = str<DashboardId>();

// The Coding rail gets only the counts; no telemetry or private suggestion text.
export const Badge = nixos.remote("badge", {
  version: 1,
  params: { thing: DashboardId },
  hostAddress: () => Server(),
  admission: obj({}),
  state: { alerts: int(), proposals: int() },
});
