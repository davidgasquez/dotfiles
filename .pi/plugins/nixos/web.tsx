import { defineFacet, idOf, type SessionId, Translations, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
  ComputerIcon,
  type ThingViewProps,
  thingPage,
  useAction,
  useHeld,
  useLinks,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { Action } from "./actions-types.ts";
import { CodingRailRows, type RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { PROJECT } from "./scope.ts";
import { Badge, DashboardKind, DashboardView } from "./contract.ts";
import { Dashboard } from "./dashboard.tsx";
import { FleetView } from "./fleet-view.tsx";
import type { RemoteHost } from "./fleet-types.ts";
import type { Snapshot } from "./model.ts";
import { messages } from "./plugin.ts";

export default defineFacet((_host, self) => {
  thingPage(self, DashboardKind, {
    title: messages.message("title"),
    icon: ComputerIcon,
    views: [
      {
        id: DashboardView,
        title: messages.message("title"),
        area: "main",
        component: Screen,
        read: [],
      },
    ],
  });
  self.contribute(CodingRailRows, [{ kind: DashboardKind.name, line: Status }]);
  self.contribute(Translations, messages.translations);
});

function Status({ row }: { row: RailRow }) {
  const thing =
    row.kind === "thing" && row.workspace === PROJECT && row.from === null
      ? idOf(DashboardKind, { thing: row.thing, kind: row.thingKind })
      : undefined;
  const counts = useHeld(Badge, thing ? { thing } : undefined, ["alerts", "proposals"] as const);
  if (counts.kind !== "ready") return null;
  const { alerts, proposals } = counts.held.data;
  if (!alerts && !proposals) return null;
  const title = [
    alerts && `${alerts} active alert${alerts === 1 ? "" : "s"}`,
    proposals && `${proposals} new suggestion${proposals === 1 ? "" : "s"}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span
      data-nixos-badge=""
      role="status"
      title={title}
      aria-label={title}
      style={{
        color: alerts ? "var(--semantic-color-text-warning)" : "var(--semantic-color-text-information)",
        fontVariantNumeric: "tabular-nums",
      }}
    >
      {alerts > 0 && <span>● {alerts}</span>}
      {proposals > 0 && <span style={{ color: "var(--semantic-color-text-information)" }}> ✦ {proposals}</span>}
    </span>
  );
}

const empty: Snapshot = { bootMs: 0, metrics: null, stats: null, runs: [], recommendations: [] };

function Screen({ held }: ThingViewProps<typeof DashboardKind, []>) {
  const links = useLinks();
  const manage = held.can.manage;
  const { overlap, error: loadError } = useAction(manage);
  const action = useAction(manage);
  const remote = useAction(manage);
  const [data, setData] = useState(empty);
  const [refreshing, setRefreshing] = useState(false);
  const [stale, setStale] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const refresh = () => setEpoch((value) => value + 1);
  const open = (workspace: SessionId) => links.open({ kind: "workspace", workspace });

  useEffect(() => {
    if (!manage) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    let fresh = true;
    let reading = false;
    let expiry: number | undefined;
    const poll = async () => {
      if (reading || document.hidden) return;
      window.clearTimeout(timer);
      reading = true;
      if (fresh) setRefreshing(true);
      expiry ??= window.setTimeout(() => setStale(true), 20_000);
      const request = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      const response = await overlap((ctx) => manage.snapshot({ refresh: fresh }, withAbortSignal(request, ctx)));
      if (signal.aborted) return;
      setRefreshing(false);
      window.clearTimeout(expiry);
      expiry = window.setTimeout(() => setStale(true), 20_000);
      setStale(response.kind !== "done");
      fresh = false;
      reading = false;
      if (response.kind === "done") setData(response.value as Snapshot);
      else setData(empty);
      timer = window.setTimeout(poll, 5000);
    };
    void poll();
    const resume = () => {
      if (!document.hidden) {
        fresh = true;
        void poll();
      }
    };
    document.addEventListener("visibilitychange", resume, { signal });
    window.addEventListener("online", resume, { signal });
    return () => {
      controller.abort();
      window.clearTimeout(expiry);
      window.clearTimeout(timer);
    };
  }, [manage, overlap, epoch]);

  if (!manage) return <p>Only the owner can operate this dashboard in the NixOS project.</p>;
  const start = async (task: Action, detail = "", recommendation?: string, remoteHost?: RemoteHost) => {
    const target = remoteHost ?? data.recommendations.find((item) => item.id === recommendation)?.target ?? "helix";
    const result = await action.run((ctx) =>
      manage.start(
        {
          action: task,
          target,
          requestId: uuidv7(),
          detail: detail.slice(0, 4000),
          ...(recommendation ? { recommendation } : {}),
        },
        ctx,
      ),
    );
    refresh();
    if (result.kind === "done") open(result.value);
  };

  return (
    <div
      data-nixos-dashboard=""
      style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, flex: 1 }}
    >
      <Dashboard
        {...data}
        stats={stale ? null : data.stats}
        metrics={stale ? null : data.metrics}
        received={data.bootMs > 0 || stale}
        refreshing={refreshing}
        open={open}
        refresh={refresh}
        start={start}
        error={action.error ?? (stale ? (loadError ?? "Live data unavailable. Reconnecting…") : null)}
        busy={action.pending || stale}
        change={async (id, status) => {
          await action.run((ctx) => manage.change({ id, status }, ctx));
          refresh();
        }}
        fleet={
          <FleetView
            inspect={async (target) => {
              const result = await remote.overlap((ctx) => manage.inspect({ target }, ctx));
              return result.kind === "done" ? result.value : { ok: false, reason: result.error };
            }}
            launch={(host, task) => start(task, "", undefined, host)}
          />
        }
      />
    </div>
  );
}
