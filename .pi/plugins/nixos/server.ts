import { hostname, uptime } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import {
  callerKeyOf,
  contribute,
  int,
  method,
  bool,
  obj,
  unknown,
  type Ctx,
  defineFacet,
  forbidden,
  type PiRoamPrincipal,
  type SessionId,
  type Static,
  uuidv7,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
  admitOwner,
  callerOfPrincipal,
  givesTo,
  makeThing,
  OneThing,
  OwnerAccess,
  ServerRuntime,
  Things,
  thingServer,
  WorkspaceKindOf,
} from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { launch } from "./actions.ts";
import { Badge, Book, DashboardKind, type RunRecord } from "./contract.ts";
import { inspectFleet, remoteLocation } from "./fleet.ts";
import { overview, running } from "./history.ts";
import { group, resolve, suggest, suggestions, transition } from "./inbox.ts";
import type { Snapshot } from "./model.ts";
import { nixos } from "./plugin.ts";
import { sampler } from "./samples.ts";
import { PROJECT } from "./scope.ts";

type Context = Ctx<PiRoamPrincipal>;
const Telemetry = nixos.local("telemetry", {
  version: 1,
  params: {},
  members: { issues: int(), checkedAt: int(), poll: method(obj({ refresh: bool() }), unknown()) },
});
const Journal = nixos.thingValue(DashboardKind, "journal", {
  version: 1,
  schema: Book,
  empty: { items: [], runs: [] },
});

async function localFolder(device: string, ctx: Context) {
  const { location } = await nearestDefaults(PROJECT, ctx);
  if (
    !device ||
    location?.kind !== "folder" ||
    location.location.machine !== device ||
    location.location.folder !== "/etc/nixos" ||
    hostname() !== "helix"
  ) {
    throw forbidden("This dashboard requires the local /etc/nixos project on helix.");
  }
  return location;
}

export default defineFacet((host) => {
  const bootMs = Date.now() - uptime() * 1000;
  const starting = new Set<string>();

  // Only install in the one existing project. A keyed make returns the same thing on reload.
  contribute(host, nixos.id("monitor"), (self) => {
    self.get(Telemetry, {});
  });
  host.serve(Telemetry, (_, self) => {
    const issues = self.writable(0);
    const checkedAt = self.writable(Date.now());
    const sample = sampler();
    // Foreground refreshes and the background monitor publish the same count.
    async function poll({ refresh }: { refresh: boolean }) {
      const data = await sample(refresh);
      issues.set((data.metrics?.alerts.length ?? 0) + (data.stats?.alerts.length ?? 0));
      checkedAt.set(Date.now());
      return data;
    }
    const kind = self.get(WorkspaceKindOf, { workspace: PROJECT }).kind;
    const device = self.get(OneThing, { kind: ThisDevice.name }).thing;
    const runtime = self.registry(ServerRuntime);
    self.onLive(async (ctx) => {
      if (hostname() !== "helix") return;
      let installed = false;
      while (!ctx.abortSignal?.aborted && kind.value === Project.name) {
        const active = await runtime.value.host.root(async (root) => {
          const folder = (await nearestDefaults(PROJECT, root)).location;
          if (
            folder?.kind !== "folder" ||
            folder.location.machine !== device.value ||
            folder.location.folder !== "/etc/nixos"
          )
            return false;
          if (!installed) {
            await makeThing(
              await root.get(Things, {}),
              DashboardKind,
              {
                workspace: PROJECT,
                name: "NixOS Control Center",
                input: {},
                by: { kind: "plugin", plugin: nixos.name },
                key: nixos.id("helix"),
              },
              root,
            );
            installed = true;
          }
          return true;
        }, ctx);
        if (active) await poll({ refresh: false });
        else issues.set(0);
        await sleep(60_000, undefined, { signal: ctx.abortSignal });
      }
    });
    return { poll, issues: self.derive([issues], ([n]) => n), checkedAt: self.derive([checkedAt], ([n]) => n) };
  });

  host.serve(
    Badge,
    ({ thing }, principal, _admitted, self) => {
      const telemetry = self.get(Telemetry, {});
      const journal = Journal.at(self, thing);
      const given = givesTo(self, PROJECT, callerOfPrincipal(principal));
      const visible = self.derive(
        [given],
        ([rows]) => rows[thing]?.depth === 0 && rows[thing]?.kind === DashboardKind.name,
      );
      return {
        alerts: self.derive([visible, telemetry.issues], ([ok, count]) => (ok ? count : 0)),
        proposals: self.derive([visible, journal.value, telemetry.checkedAt], ([ok, book, checkedAt]) =>
          ok
            ? suggestions(book.items, checkedAt).filter(
                (item) => item.status === "suggested" && group(item, bootMs) === "Open",
              ).length
            : 0,
        ),
      };
    },
    { admit: admitOwner },
  );

  thingServer(host, DashboardKind, {
    values: [Journal],
    implement: ({ thing, workspace, caller, self }) => {
      const journal = Journal.at(self, thing);
      const runtime = self.registry(ServerRuntime);
      const connections = self.registry(MachineConnections);
      const owner = self.get(OwnerAccess, { callerKey: callerKeyOf(caller) }).owner;
      const given = givesTo(self, workspace, caller);
      const device = self.get(OneThing, { kind: ThisDevice.name }).thing;
      const things = self.get(Things, {});
      const telemetry = self.get(Telemetry, {});

      function location(ctx: Context) {
        if (
          given.value[thing]?.depth !== 0 ||
          !given.value[device.value]?.ticks.includes("use") ||
          !owner.value ||
          workspace !== PROJECT ||
          ctx.principal?.kind !== "person"
        ) {
          throw forbidden("Only the owner can operate this dashboard in the NixOS project.");
        }
        return localFolder(device.value, ctx);
      }

      async function source(ctx: Context) {
        if (
          caller.kind !== "agent" ||
          workspace !== caller.session ||
          given.value[thing]?.depth !== 1 ||
          (await ctx.get(Workspace, { workspace })).info.value.parent !== PROJECT
        ) {
          throw forbidden("Only agents in this project's sessions may suggest actions.");
        }
        await runtime.value.host.root((root) => localFolder(device.value, root), ctx);
        return caller.session;
      }

      async function current(ctx: Context) {
        const book = journal.value.value;
        const rows = book.runs.flatMap((run) => (run.session ? [run.session] : []));
        return overview(book, rows.length ? await things.factsOf({ rows }, ctx) : [], Date.now());
      }

      return {
        async snapshot({ refresh }, ctx) {
          await location(ctx);
          const [data, activity] = await Promise.all([telemetry.poll({ refresh }, ctx), current(ctx)]);
          return { bootMs, ...(data as Pick<Snapshot, "stats" | "metrics">), ...activity } satisfies Snapshot;
        },
        async inspect({ target }, ctx) {
          await location(ctx);
          return inspectFleet(target, PROJECT, ctx.principal!, connections.value, ctx);
        },
        async change({ id, status }, ctx) {
          await location(ctx);
          const now = Date.now();
          return journal.update(
            (book) => ({
              ...book,
              items: transition(book.items, id, status, now, now + 86_400_000),
            }),
            ctx,
          );
        },
        async start({ action, target, requestId, detail, recommendation }, ctx) {
          const local = await location(ctx);
          const key = target + ":" + action;
          if (starting.has(key)) throw forbidden("Already starting this agent.");
          starting.add(key);
          try {
            const { runs } = await current(ctx);
            const retry = runs.find((r) => r.id === requestId);
            if (retry?.session) return retry.session;
            if (retry || runs.some((r) => r.target === target && r.action === action && running(r))) {
              throw forbidden("This action already has a session. Open it from Recent activity.");
            }
            const folder =
              target === "helix"
                ? local
                : {
                    kind: "folder" as const,
                    location: await remoteLocation(target, PROJECT, ctx.principal!, connections.value, ctx),
                  };
            const started = Date.now();
            const record: Static<typeof RunRecord> = {
              action,
              target,
              started,
              id: requestId,
              ...(recommendation ? { recommendation } : {}),
            };
            let context = detail;
            await journal.update((book) => {
              if (book.runs.some((run) => run.id === requestId)) throw forbidden("Duplicate launch.");
              let items = book.items;
              if (recommendation) {
                const item = items.find((row) => row.id === recommendation);
                if (
                  !item ||
                  item.action !== action ||
                  target !== (item.target ?? "helix") ||
                  item.status === "resolved" ||
                  item.status === "dismissed"
                ) {
                  throw forbidden("This recommendation has changed. Refresh first.");
                }
                context = [item.title, item.evidence, item.benefit].join("\n");
                items = transition(items, item.id, "accepted", started);
              }
              return { items, runs: [record, ...book.runs].slice(0, 40) };
            }, ctx);
            const mark = (patch: { session?: SessionId; error?: string }) =>
              journal.update(
                (book) => ({
                  ...book,
                  runs: book.runs.map((run) => (run.id === requestId ? { ...run, ...patch } : run)),
                }),
                ctx,
              );
            try {
              return await launch(
                runtime.value,
                ctx,
                action,
                context,
                requestId,
                async (session) => {
                  await mark({ session });
                },
                folder,
                target,
              );
            } catch (error) {
              await mark({ error: "Could not start the agent. Check the session and project defaults." });
              throw error;
            }
          } finally {
            starting.delete(key);
          }
        },
        async suggestions(_, ctx) {
          const session = await source(ctx);
          return {
            items: suggestions(journal.value.value.items, Date.now()).filter((item) => item.session === session),
          };
        },
        async suggest(input, ctx) {
          const session = await source(ctx);
          let result!: Static<typeof Book>["items"][number];
          const now = Date.now(),
            id = uuidv7();
          await journal.update((book) => {
            const items = suggest(book.items, input, session, now, id);
            items[0]!.target ??= book.runs.find((run) => run.session === session)?.target ?? "helix";
            result = { ...items[0]! };
            return { ...book, items };
          }, ctx);
          return result;
        },
        async resolve({ id }, ctx) {
          const session = await source(ctx);
          let result!: Static<typeof Book>["items"][number];
          const now = Date.now();
          await journal.update((book) => {
            const items = resolve(book.items, id, session, now);
            result = { ...items.find((item) => item.id === id)! };
            return { ...book, items };
          }, ctx);
          return result;
        },
      };
    },
  });
});
