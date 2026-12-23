import { Button, IconButton } from "@earendil-works/elanor-react";
import { group } from "./inbox.ts";
import { useState, type ReactNode } from "react";
import { ACTIONS, ACTION_INFO, type Action } from "./actions-types.ts";
import type { DashboardProps, Run } from "./model.ts";
import type { NixStats } from "./nixstats-types.ts";
import { bytes, clock, date, missing, uptime } from "./ui-data.ts";
import { Icon } from "./ui-icons.tsx";
import { Monitor } from "./ui-monitor.tsx";
import s from "./ui-dashboard.module.css";

function Host({ stats, metrics, refreshing, refresh, received }: DashboardProps) {
  const count = (stats?.alerts.length ?? 0) + (metrics?.alerts.length ?? 0);
  const partial =
    !stats ||
    !metrics ||
    !stats.filesystems.length ||
    stats.rebootNeeded == null ||
    stats.profileActive == null ||
    stats.failedUnits == null ||
    stats.jobs.some((j) => j.status === "unknown");
  return (
    <header className={s.split}>
      <div className={s.identity}>
        <svg viewBox="-22 -22 44 44" width="40" height="40" aria-hidden="true" fill="currentColor">
          {[0, 60, 120, 180, 240, 300].map((angle) => (
            <path
              key={angle}
              d="M-2.4 -6.5L5 -19.3H.3L-7.1 -6.5Z M-8.5 -6.5H-17.5L-15.15 -2.45H-10.85Z"
              transform={`rotate(${angle})`}
            />
          ))}
        </svg>
        <div>
          <div className={s.host}>
            <h1>{stats?.host ?? "helix"}</h1>
            <span
              className={s.state}
              role="status"
              data-state={!received ? "pending" : count ? "alert" : partial ? "partial" : "clear"}
            >
              {!received
                ? "Connecting"
                : count
                  ? `${count} active alert${count > 1 ? "s" : ""}`
                  : partial
                    ? !stats && !metrics
                      ? "Offline"
                      : "Partial data"
                    : "No active alerts"}
            </span>
          </div>
          <div className={s.meta}>
            {stats ? (
              <>
                {" "}
                {stats.os.split(".").slice(0, 2).join(".")} · Generation {stats.generation ?? missing} · Up{" "}
                {uptime(stats.uptimeSec)}
              </>
            ) : (
              "NixOS Control Center"
            )}
          </div>
        </div>
      </div>
      <div className={s.controls}>
        <span className={s.meta} title="Performance updates every 5 seconds. System checks run every 15 seconds.">
          {refreshing
            ? "Refreshing…"
            : metrics
              ? `Live · ${clock(metrics.at)}`
              : stats
                ? `Checked ${clock(stats.at)}`
                : "Waiting for data"}
        </span>
        <IconButton
          title="Refresh system data"
          aria-label="Refresh system data"
          density="default"
          disabled={refreshing}
          onClick={refresh}
        >
          <Icon name="refresh" />
        </IconButton>
      </div>
    </header>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={s.fact}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Maintenance({ stats }: { stats: NixStats }) {
  return (
    <section className={s.panel}>
      <div className={s.split}>
        <h2>
          <Icon name="schedule" /> Maintenance
        </h2>
        <span className={s.meta}>Checked {clock(stats.at)}</span>
      </div>
      {stats.jobs.map((job) => (
        <div key={job.name} className={s.job}>
          <div className={s.split}>
            <b>{job.name}</b>
            {job.status !== "idle" && (
              <span className={s.badge} data-state={job.status}>
                {job.status === "failed" ? "Failed now" : job.status}
              </span>
            )}
          </div>
          <div className={s.split}>
            <span className={s.meta}>Next run</span>
            {job.nextMs ? date(job.nextMs) : "No scheduled time"}
          </div>
        </div>
      ))}
      <details className={s.previous}>
        <summary>Last recorded runs</summary>
        {stats.jobs.map((job) => (
          <div key={job.name} className={s.job}>
            <div className={s.split}>
              <b>{job.name}</b>
              <span>
                {job.lastStatus === "success"
                  ? "Succeeded"
                  : job.lastStatus === "failed"
                    ? "Failed"
                    : job.lastStatus === "skipped"
                      ? "Skipped"
                      : "Unknown"}
              </span>
            </div>
            <div>
              {job.lastMs ? date(job.lastMs) : "No time recorded"}
              {job.lastBoot === "previous" ? " · Before reboot" : job.lastBoot === "current" ? " · This boot" : ""}
            </div>
          </div>
        ))}
      </details>
    </section>
  );
}

function System({ stats: n }: { stats: NixStats | null }) {
  if (!n) return <div className={s.panel}>System checks unavailable. Retrying…</div>;
  const { git, failedUnits, builds } = n;
  return (
    <div className={s.sidebar}>
      <section className={s.panel}>
        <div className={s.split}>
          <h2>
            <Icon name="health" /> System health
          </h2>
          <span
            className={s.badge}
            data-state={failedUnits == null ? "unknown" : failedUnits.length ? "failed" : "success"}
          >
            {failedUnits == null
              ? "Units unknown"
              : failedUnits.length
                ? `${failedUnits.length} failed`
                : "No failed units"}
          </span>
        </div>
        <dl className={s.list}>
          <Fact label="Kernel">
            {n.kernel}
            {n.rebootNeeded === true ? " · reboot needed" : n.rebootNeeded == null ? " · reboot unknown" : ""}
          </Fact>
          <Fact label="Profile">
            {n.profileActive == null ? missing : n.profileActive ? "Active" : "Differs from running"}
          </Fact>
          <Fact label="Boot time">
            {n.bootSec == null ? missing : `${n.bootSec.toFixed(1)} s`}
            {n.typicalBootSec != null && ` · ${n.typicalBootSec.toFixed(1)} s median`}
          </Fact>
          <Fact label="Checkout">
            {git
              ? `${git.branch} · ${git.commit}${git.changes ? " · " + git.changes + " changes" : " · clean"}`
              : missing}
          </Fact>
          {git && (git.ahead > 0 || git.behind > 0) && (
            <Fact label="Upstream">
              {git.ahead} ahead · {git.behind} behind
            </Fact>
          )}
          <Fact label="Nix store">
            {bytes(n.storeNarBytes)} logical · {n.storePaths?.toLocaleString() ?? missing} paths
          </Fact>
          <Fact label="Builders">{builds?.length === 0 ? "Idle" : (builds?.length ?? missing)}</Fact>
        </dl>
        {!!builds?.length && <div className={s.meta}>{builds.join(", ")}</div>}
        <details>
          <summary>Configuration &amp; versions</summary>
          <dl className={s.list}>
            <Fact label="Release">{n.os}</Fact>
            <Fact label="Nix">{n.nixVersion ?? missing}</Fact>
            <Fact label="nixpkgs">
              {n.pinMatches == null ? missing : n.pinMatches ? "Matches checkout" : "Differs from checkout"}
            </Fact>
            <Fact label="Generation">
              #{n.generation ?? missing} · {date(n.generationMs)}
            </Fact>
          </dl>
        </details>
        {!!n.recentGenerations?.length && (
          <details>
            <summary>Recent generations · {n.generations ?? missing} total</summary>
            <dl className={s.list}>
              {n.recentGenerations.map((row) => (
                <Fact key={row.id} label={`#${row.id}${row.id === n.generation ? " · selected" : ""}`}>
                  {date(row.at)}
                </Fact>
              ))}
            </dl>
          </details>
        )}
        {!!n.pins?.length && (
          <details>
            <summary>Flake inputs · {n.pins.length}</summary>
            <dl className={s.list}>
              {n.pins.map((pin) => (
                <Fact key={pin.name} label={pin.name}>
                  {pin.revision.slice(0, 8)} · {date(pin.at)}
                </Fact>
              ))}
            </dl>
          </details>
        )}
      </section>
      <Maintenance stats={n} />
    </div>
  );
}

function localAgent(runs: Run[], action: Action) {
  return runs.find(
    (r) =>
      r.action === action && (!r.target || r.target === "helix") && (r.status === "running" || r.status === "starting"),
  );
}

function Alerts({ metrics, stats, start, busy, runs, open }: DashboardProps) {
  const findings = [
    ...(stats?.alerts ?? []).map((a) => ({
      ...a,
      action: (a.key.startsWith("disk-") ? "storage" : "health") as Action,
    })),
    ...(metrics?.alerts ?? []).map((a) => ({ ...a, action: "performance" as const })),
  ];
  if (!findings.length) return null;
  return (
    <section aria-label="Monitor alerts" className={s.alerts}>
      <h2>
        <Icon name="warning" /> Active alerts
      </h2>
      {findings.map((a) => {
        const active = localAgent(runs, a.action);
        return (
          <div className={s.split} key={a.key}>
            <div>
              <b>{a.title}</b>
              <div className={s.meta}>{a.evidence}</div>
            </div>
            <Button
              disabled={active ? !active.session : busy}
              hierarchy="secondary"
              onClick={() => (active?.session ? open(active.session) : start(a.action, `${a.title}: ${a.evidence}`))}
            >
              {active ? (active.session ? "Open agent" : "Starting…") : "Ask agent"}
            </Button>
          </div>
        );
      })}
    </section>
  );
}

function Actions({ start, busy, runs, open }: DashboardProps) {
  return (
    <section>
      <div className={s.split}>
        <h2>Agent actions</h2>
        <span className={s.meta}>
          Each action opens a private session. Agents are instructed to ask before changes.
        </span>
      </div>
      <div className={s.actions}>
        {ACTIONS.map((key) => {
          const info = ACTION_INFO[key];
          const active = localAgent(runs, key);
          return (
            <Button
              key={key}
              className={s.action}
              hierarchy="tertiary"
              disabled={active ? !active.session : busy}
              onClick={() => (active?.session ? open(active.session) : start(key))}
            >
              <span className={s.symbol}>
                <Icon name={key} />
              </span>
              <span>
                <b>{info.title}</b>
                <span className={s.detail}>
                  {active ? (active.session ? "Open running agent" : "Starting…") : info.description}
                </span>
              </span>
              <Icon name="arrow" />
            </Button>
          );
        })}
      </div>
    </section>
  );
}

function Inbox({ bootMs, recommendations, runs, change, open, start, busy }: DashboardProps) {
  const [filter, setFilter] = useState("Open");
  const items = recommendations.filter((r) => group(r, bootMs) === filter);
  const earlier = recommendations.filter((r) => group(r, bootMs) === "Earlier").length;
  return (
    <section className={s.panel}>
      <div className={s.split}>
        <h2>
          <Icon name="inbox" /> Agent suggestions
        </h2>
        <div className={s.controls}>
          {["Open", "Snoozed", "Earlier", "Closed"].map((tab) => (
            <Button
              density="compact"
              hierarchy={tab === filter ? "secondary" : "tertiary"}
              aria-pressed={tab === filter}
              key={tab}
              onClick={() => setFilter(tab)}
            >
              {tab}
              {tab === "Earlier" && !!earlier && ` · ${earlier}`}
            </Button>
          ))}
        </div>
      </div>
      <p className={s.meta}>
        {filter === "Earlier"
          ? "Health and performance suggestions from before the last reboot. Reopen to review them."
          : "These are dated observations from agents, not live alerts."}
      </p>
      {!items.length && (
        <div className={s.empty}>
          {filter === "Open"
            ? "No open suggestions. Agents in this project can leave findings here for review."
            : `No ${filter.toLowerCase()} suggestions.`}
        </div>
      )}
      {items.map((r) => {
        const run = runs.find((a) => a.recommendation === r.id && a.session);
        return (
          <article className={s.item} key={r.id}>
            <div className={s.split}>
              <strong>{r.title}</strong>
              <span className={s.badge} data-state={r.status}>
                {r.status}
              </span>
            </div>
            <div className={s.meta}>
              {r.target ?? "helix"} · {r.priority} priority · {r.risk} risk ·{" "}
              {r.status === "snoozed" ? `Until ${date(r.snoozedUntil)}` : date(r.updated)}
            </div>
            <p>{r.evidence}</p>
            <p className={s.meta}>Expected benefit: {r.benefit}</p>
            <div className={s.controls}>
              {filter === "Open" ? (
                <>
                  {r.status !== "running" && (
                    <Button disabled={busy} hierarchy="secondary" onClick={() => start(r.action, undefined, r.id)}>
                      {ACTION_INFO[r.action].title} on {r.target ?? "helix"}
                    </Button>
                  )}
                  {r.status === "suggested" && (
                    <Button disabled={busy} hierarchy="tertiary" onClick={() => change(r.id, "accepted")}>
                      Accept
                    </Button>
                  )}
                  {r.status !== "running" && (
                    <>
                      <Button disabled={busy} hierarchy="tertiary" onClick={() => change(r.id, "snoozed")}>
                        Snooze 24h
                      </Button>
                      <Button disabled={busy} hierarchy="tertiary" onClick={() => change(r.id, "dismissed")}>
                        Dismiss
                      </Button>
                    </>
                  )}
                  <Button disabled={busy} hierarchy="tertiary" onClick={() => change(r.id, "resolved")}>
                    Resolve
                  </Button>
                </>
              ) : (
                <>
                  <Button disabled={busy} hierarchy="secondary" onClick={() => change(r.id, "suggested")}>
                    Reopen
                  </Button>
                  {filter === "Earlier" && (
                    <Button disabled={busy} hierarchy="tertiary" onClick={() => change(r.id, "dismissed")}>
                      Dismiss
                    </Button>
                  )}
                </>
              )}
              {run?.session && (
                <Button hierarchy="tertiary" onClick={() => run.session && open(run.session)}>
                  Open agent
                </Button>
              )}
              <Button hierarchy="tertiary" iconEnd={<Icon name="arrow" />} onClick={() => open(r.session)}>
                Source
              </Button>
            </div>
          </article>
        );
      })}
    </section>
  );
}

function Activity({ runs, open }: DashboardProps) {
  const [all, setAll] = useState(false);
  const rows = [...runs].sort((a, b) => b.started - a.started);
  return (
    <section className={s.panel}>
      <h2>
        <Icon name="history" /> Recent activity
      </h2>
      {!rows.length && <div className={s.empty}>Start an agent to track its session here.</div>}
      {(all ? rows : rows.slice(0, 5)).map((r: Run) => (
        <div className={s.item} key={r.id}>
          <div className={s.split}>
            <div>
              <b>{ACTION_INFO[r.action].title}</b>
              <div className={s.meta}>
                {r.target && `${r.target} · `}
                {date(r.started)}
              </div>
            </div>
            <div className={s.controls}>
              <span className={s.badge} data-state={r.status}>
                {r.status}
              </span>
              {r.session && (
                <IconButton
                  aria-label={`Open ${ACTION_INFO[r.action].title} session`}
                  onClick={() => r.session && open(r.session)}
                >
                  <Icon name="arrow" />
                </IconButton>
              )}
            </div>
          </div>
          {r.error && <div className={s.problem}>{r.error}</div>}
        </div>
      ))}
      {rows.length > 5 && (
        <Button hierarchy="tertiary" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      )}
    </section>
  );
}

const pages = { overview: "Overview", agents: "Agents", inbox: "Inbox", fleet: "Fleet" } as const;
type Page = keyof typeof pages;

export function Dashboard(props: DashboardProps) {
  const [page, setPage] = useState<Page>("overview");
  const count = props.recommendations.filter((item) => group(item, props.bootMs) === "Open").length;
  return (
    <div className={s.root} data-selectable="">
      <div className={s.body}>
        <Host {...props} />
        <nav className={s.nav} aria-label="Control center">
          {(Object.keys(pages) as Page[]).map((key) => (
            <button
              type="button"
              key={key}
              aria-current={page === key ? "page" : undefined}
              onClick={() => setPage(key)}
            >
              <Icon name={key} />
              {pages[key]}
              {key === "inbox" && count > 0 && <span>{count}</span>}
            </button>
          ))}
        </nav>
        {props.error && (
          <div role="alert" className={s.problem}>
            {props.error}
          </div>
        )}
        <Alerts {...props} />
        {!props.received && <p className={s.meta}>Reading local system data…</p>}
        {props.received && (
          <>
            <div className={s.layout} hidden={page !== "overview"}>
              <Monitor {...props} />
              <System stats={props.stats} />
            </div>
            <div hidden={page !== "agents"} className={s.stack}>
              <Actions {...props} />
              <Activity {...props} />
            </div>
            <div hidden={page !== "inbox"}>
              <Inbox {...props} />
            </div>
            <div hidden={page !== "fleet"}>{props.fleet}</div>
          </>
        )}
      </div>
    </div>
  );
}
