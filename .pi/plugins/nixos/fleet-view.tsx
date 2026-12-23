import { Button } from "@earendil-works/elanor-react";
import { useState } from "react";
import { ACTION_INFO, ACTIONS, type Action } from "./actions-types.ts";
import { type FleetReport, REMOTES, type RemoteHost } from "./fleet-types.ts";
import { bytes, date, percent, uptime } from "./ui-data.ts";
import s from "./ui-dashboard.module.css";

type FleetProps = {
  inspect(host: RemoteHost): Promise<FleetReport>;
  launch(host: RemoteHost, action: Action): Promise<void>;
};

function Remote({ host, inspect, launch }: FleetProps & { host: RemoteHost }) {
  const [report, setReport] = useState<FleetReport>();
  const [busy, setBusy] = useState<"inspect" | Action>();
  const [error, setError] = useState("");
  async function run(task: "inspect" | Action) {
    if (busy) return;
    setBusy(task);
    setError("");
    try {
      if (task === "inspect") setReport(await inspect(host));
      else await launch(host, task);
    } catch {
      setError(
        task === "inspect"
          ? "Could not check the machine. Try again."
          : "Could not start the agent. Check recent activity.",
      );
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <article className={s.item} aria-busy={!!busy}>
      <div className={s.split}>
        <div>
          <b>{host === "zephyr" ? "Zephyr" : "Tau"}</b>
          <span className={s.meta}> · {host === "zephyr" ? "Laptop" : "Raspberry Pi 5"}</span>
        </div>
        <Button hierarchy="secondary" disabled={!!busy} onClick={() => run("inspect")}>
          {busy === "inspect" ? "Checking…" : `Check ${host}`}
        </Button>
      </div>
      <div aria-live="polite">
        {report && !report.ok && <div className={s.meta}>{report.reason}</div>}
        {report?.ok && (
          <>
            <p>
              CPU {percent(report.cpu)} · Load (1m) {report.load.toFixed(2)} · RAM{" "}
              {bytes(report.totalMemory - report.availableMemory)} / {bytes(report.totalMemory)} · Root{" "}
              {bytes(report.freeDisk)} free of {bytes(report.totalDisk)}
            </p>
            <p className={s.meta}>
              Checked {date(report.at)} · Up {uptime(report.uptime)} · Generation {report.generation ?? "—"} ·{" "}
              {report.failed} failed {report.failed === 1 ? "unit" : "units"}
            </p>
            {report.canLaunch ? (
              <details>
                <summary>Start a private agent on {host}</summary>
                <div className={s.controls}>
                  {ACTIONS.map((action) => (
                    <Button hierarchy="tertiary" key={action} disabled={!!busy} onClick={() => run(action)}>
                      {busy === action ? "Starting…" : ACTION_INFO[action].title}
                    </Button>
                  ))}
                </div>
              </details>
            ) : (
              <div className={s.meta}>To start an agent, enable Work here on {host}.</div>
            )}
          </>
        )}
        {error && <div className={s.problem}>{error}</div>}
      </div>
    </article>
  );
}

export function FleetView(props: FleetProps) {
  return (
    <section className={s.panel}>
      <div className={s.split}>
        <h2>Remote machines</h2>
        <span className={s.meta}>On demand via Pi SSH hosts · no background connections</span>
      </div>
      {REMOTES.map((host) => (
        <Remote key={host} host={host} {...props} />
      ))}
    </section>
  );
}
