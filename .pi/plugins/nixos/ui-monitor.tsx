import { Button } from "@earendil-works/elanor-react";
import { useId, useMemo, useState, type PointerEvent } from "react";
import type { DashboardProps } from "./model.ts";
import type { Metrics } from "./metrics-types.ts";
import type { NixStats } from "./nixstats-types.ts";
import {
  coverage,
  nearest,
  xPosition,
  yPosition,
  bytes,
  clock,
  missing,
  percent,
  ranges,
  rate,
  temperature,
  trace,
  windowOf,
  type Field,
  type Range,
  type Timeline,
} from "./ui-data.ts";
import { Icon } from "./ui-icons.tsx";
import c from "./ui-chart.module.css";
import s from "./ui-dashboard.module.css";

const views = {
  cpu: { label: "CPU", fields: ["cpu"], format: percent },
  memory: { label: "Memory", fields: ["memory"], format: percent },
  gpu: { label: "GPU", fields: ["gpu"], format: percent },
  storage: { label: "Disk I/O", fields: ["read", "write"], format: rate },
  network: { label: "Network", fields: ["rx", "tx"], format: rate },
  thermal: { label: "Thermals", fields: ["cpuTemp", "gpuTemp"], format: temperature },
} as const;
type View = keyof typeof views;
const labels: Record<Field, string> = {
  cpu: "CPU",
  memory: "Memory",
  gpu: "GPU",
  read: "Read",
  write: "Write",
  rx: "In",
  tx: "Out",
  cpuTemp: "CPU",
  gpuTemp: "GPU",
};
const tiles = ["cpu", "memory", "gpu", "storage"] as const;

function Tiles({
  metrics: m,
  stats,
  view,
  select,
}: {
  metrics: Metrics;
  stats: NixStats | null;
  view: View;
  select: (v: View) => void;
}) {
  const disk = stats?.filesystems.find((f) => f.path === "/");
  const used = disk && disk.totalBytes ? (1 - disk.freeBytes / disk.totalBytes) * 100 : null;
  const timeline = windowOf(m, "5m");
  const [usedRam, unit] = bytes(m.ram.used).split(" ");
  const totalRam = bytes(m.ram.total);
  const details = {
    cpu: [temperature(m.cpuTemp), `${m.cores.length} threads`].filter((v) => v !== missing).join(" · "),
    memory: `${totalRam.endsWith(" " + unit) ? usedRam : bytes(m.ram.used)} / ${totalRam}`,
    gpu:
      [temperature(m.gpuTemp), m.gpuWatts != null && `${Math.round(m.gpuWatts)} W`]
        .filter((v) => v && v !== missing)
        .join(" · ") || "No sensor data",
    storage: disk ? `${bytes(disk.freeBytes)} free` : "Unavailable",
  };
  return (
    <div className={s.tiles}>
      {tiles.map((key) => {
        const value = key === "storage" ? used : m[key];
        return (
          <Button
            key={key}
            className={s.tile}
            title={"Show " + views[key].label + " history"}
            hierarchy="tertiary"
            data-view={key}
            aria-pressed={key === view}
            onClick={() => select(key)}
          >
            <span className={s.tileLabel}>
              <Icon name={key} />
              {key === "storage" ? "Root disk" : views[key].label}
            </span>
            <span className={s.value}>{percent(value)}</span>
            <span className={s.detail}>{details[key]}</span>
            <svg className={s.spark} viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
              {key === "storage" ? (
                <rect width={(used ?? 0) * 10} height="100" y="0" fill="currentColor" />
              ) : (
                <path
                  d={trace(timeline, key, 100).line}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                />
              )}
            </svg>
          </Button>
        );
      })}
    </div>
  );
}

function Plot({ timeline, view }: { timeline: Timeline; view: View }) {
  const gradient = useId();
  // Pin a reading by time rather than shifting it whenever live data arrives.
  const [picked, setPicked] = useState<number | null>(null);
  const { points, to } = timeline;
  const { fields, format, label } = views[view];
  // Don't rebuild hundreds of vertices on every pointer movement.
  const { readings, from, ceiling, paths } = useMemo(() => {
    const readings = points.filter((p) => fields.some((key) => p[key] != null));
    const from = readings[0]?.at ?? to;
    const peak = readings.reduce((max, p) => Math.max(max, ...fields.map((k) => p[k] ?? 0)), 0);
    const ceiling =
      format === rate ? 2 ** Math.ceil(Math.log2(Math.max(1024, peak))) : Math.max(100, Math.ceil(peak / 10) * 10);
    const paths = fields.map((field) => trace({ points, from, to }, field, ceiling));
    return { readings, from, ceiling, paths };
  }, [points, to, fields, format]);
  const latest = points[points.length - 1]!;
  const head = (
    <div className={c.legend}>
      {fields.map((k) => (
        <span key={k}>
          {labels[k]} <b>{format(latest[k])}</b>
        </span>
      ))}
      <small>
        {readings.length
          ? readings.length === 1
            ? "1 sample"
            : coverage(to - from) + " · " + readings.length + " samples"
          : "No samples"}
      </small>
    </div>
  );

  if (readings.length < 2) {
    const first = readings[0];
    const message = first
      ? "One reading at " + clock(first.at) + " · Trend needs two samples"
      : points.length === 1 && (view === "cpu" || format === rate)
        ? "Rates appear after the second sample"
        : "No " + label + " readings in this range";
    return (
      <div data-view={view} className={c.chart}>
        {head}
        <div className={c.empty}>{message}</div>
      </div>
    );
  }
  const showCursor = picked !== null && picked >= from && picked <= to;
  const index = showCursor ? nearest(readings, picked) : readings.length - 1;
  const sample = readings[index]!;
  const x = xPosition({ points, from, to }, sample.at);
  const inspect = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = from + ((event.clientX - box.left) / box.width) * (to - from);
    setPicked(readings[nearest(readings, at)]!.at);
  };
  const values = fields.map((k) => labels[k] + " " + format(sample[k]));
  const ticks = to - from < 4000 ? [0, 1] : [0, 0.25, 0.5, 0.75, 1];
  return (
    <div data-view={view} className={c.chart}>
      {head}
      <div className={c.plot}>
        <div
          className={c.graph}
          role="slider"
          tabIndex={0}
          aria-label={label + " history"}
          aria-valuemin={0}
          aria-valuemax={readings.length - 1}
          aria-valuenow={index}
          aria-valuetext={clock(sample.at) + ", " + values.join(", ")}
          onPointerDown={(e) => {
            e.currentTarget.focus({ preventScroll: true });
            inspect(e);
          }}
          onPointerMove={inspect}
          onPointerCancel={() => setPicked(null)}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setPicked(null);
          }}
          onBlur={() => setPicked(null)}
          onKeyDown={(e) => {
            let next = index;
            switch (e.key) {
              case "ArrowLeft":
              case "ArrowDown":
                next--;
                break;
              case "ArrowRight":
              case "ArrowUp":
                next++;
                break;
              case "Home":
                next = 0;
                break;
              case "End":
                next = readings.length - 1;
                break;
              case "Escape":
                if (showCursor) {
                  e.preventDefault();
                  e.stopPropagation();
                }
                setPicked(null);
                return;
              default:
                return;
            }
            e.preventDefault();
            setPicked(readings[Math.max(0, Math.min(next, readings.length - 1))]!.at);
          }}
        >
          <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
                <stop offset="0%" stopColor="var(--tone)" stopOpacity="0.24" />
                <stop offset="100%" stopColor="var(--tone)" stopOpacity="0.025" />
              </linearGradient>
            </defs>
            <path
              className={c.grid}
              d="M0 2H1000 M0 26H1000 M0 50H1000 M0 74H1000 M0 98H1000"
              vectorEffect="non-scaling-stroke"
            />
            {fields.map((key, i) => {
              const { line, area } = paths[i]!;
              return (
                <g key={key}>
                  {i === 0 && <path d={area} fill={"url(#" + gradient + ")"} />}
                  <path className={i === 0 ? c.line : c.second} d={line} vectorEffect="non-scaling-stroke" />
                </g>
              );
            })}
          </svg>
          <div className={c.marker} style={{ left: x + "%" }} data-active={showCursor}>
            {fields.map(
              (k, i) =>
                sample[k] != null && (
                  <span
                    key={k}
                    className={c.dot}
                    style={{
                      top: yPosition(sample[k], ceiling) + "%",
                      background: i === 0 ? "var(--tone)" : "var(--alt)",
                    }}
                  />
                ),
            )}
            {showCursor && (
              <div className={c.tip} data-left={x > 50}>
                <time>{clock(sample.at)}</time>
                {values.map((v) => (
                  <b key={v}>{v}</b>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className={c.scale}>
          <span>{format(ceiling)}</span>
          <span>{format(ceiling / 2)}</span>
          <span>0</span>
        </div>
        <div className={c.axis}>
          {ticks.map((f) => (
            <span key={f}>{clock(from + f * (to - from))}</span>
          ))}
        </div>
      </div>
    </div>
  );
}

function Breakdown({ m, stats, view }: { m: Metrics; stats: NixStats | null; view: View }) {
  const { ram, swap, zram } = m;
  if (view === "memory")
    return (
      <div className={s.facts}>
        <span>
          Available <b>{bytes(ram.available)}</b>
        </span>
        <span>
          Cache <b>{bytes(ram.cache)}</b>
        </span>
        <span>
          Pressure <b>{percent(ram.pressure)}</b>
        </span>
        <span>
          Swap{" "}
          <b>
            {bytes(swap.used)} / {bytes(swap.total)}
          </b>
        </span>
        {zram && (
          <span>
            ZRAM{" "}
            <b>
              {bytes(zram.original)} → {bytes(zram.physical)}
            </b>
          </span>
        )}
      </div>
    );
  if (view === "cpu")
    return (
      <div className={s.facts}>
        <span>
          Load (1 / 5 / 15m) <b>{m.load.map((v) => v.toFixed(2)).join(" · ")}</b>
        </span>
        {m.mhz != null && (
          <span>
            Clock <b>{Math.round(m.mhz)} MHz</b>
          </span>
        )}
        <details>
          <summary>{m.cores.length} logical CPUs</summary>
          <div className={s.facts}>
            {m.cores.map((v, i) => (
              <span key={`cpu${i}`}>
                #{i} <b>{percent(v)}</b>
              </span>
            ))}
          </div>
        </details>
      </div>
    );
  if (view === "gpu")
    return (
      <div className={s.facts}>
        <span>
          VRAM <b>{m.vram ? `${bytes(m.vram.used)} / ${bytes(m.vram.total)}` : missing}</b>
        </span>
        <span>
          Temperature <b>{temperature(m.gpuTemp)}</b>
        </span>
        <span>
          Power <b>{m.gpuWatts == null ? missing : `${m.gpuWatts.toFixed(1)} W`}</b>
        </span>
      </div>
    );
  if (view === "network")
    return (
      <div className={s.facts}>
        {m.interfaces.map((n) => (
          <span key={n.name}>
            {n.name}{" "}
            <b>
              ↓ {rate(n.rx)} ↑ {rate(n.tx)}
            </b>
          </span>
        ))}
        {!m.interfaces.length && "No active interfaces"}
      </div>
    );
  if (view === "thermal")
    return (
      <div className={s.facts}>
        {m.temperatures.map((t, i) => (
          <span key={`${i}:${t.name}`}>
            {t.name} <b>{temperature(t.celsius)}</b>
          </span>
        ))}
        {m.fans.map((f, i) => (
          <span key={`${i}:${f.name}`}>
            {f.name} <b>{f.rpm} RPM</b>
          </span>
        ))}
        {!m.temperatures.length && !m.fans.length && "No sensor data"}
      </div>
    );
  return (
    <div className={s.facts}>
      {stats?.filesystems.map((f) => (
        <span key={f.path}>
          {f.path}{" "}
          <b>
            {bytes(f.freeBytes)} free of {bytes(f.totalBytes)}
          </b>
        </span>
      ))}
    </div>
  );
}

function Processes({ m }: { m: Metrics }) {
  const [sort, setSort] = useState<"cpu" | "rss">("cpu");
  return (
    <details className={s.processes}>
      <summary>Top processes</summary>
      <table>
        <thead>
          <tr>
            <th>Process</th>
            <th>PID</th>
            {(["cpu", "rss"] as const).map((key) => (
              <th key={key} aria-sort={sort === key ? "descending" : "none"}>
                <Button hierarchy="tertiary" density="compact" onClick={() => setSort(key)}>
                  {key.toUpperCase()}
                  {sort === key ? " ↓" : ""}
                </Button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...m.processes]
            .sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1))
            .map((p) => (
              <tr key={p.pid}>
                <td>{p.name}</td>
                <td>{p.pid}</td>
                <td>{percent(p.cpu)}</td>
                <td>{bytes(p.rss)}</td>
              </tr>
            ))}
        </tbody>
      </table>
      CPU relative to one logical core · RSS is resident memory
    </details>
  );
}

export function Monitor({ metrics: m, stats, busy, start }: DashboardProps) {
  const [view, select] = useState<View>("cpu");
  const [range, setRange] = useState<Range>("5m");
  if (!m) return <div className={s.panel}>Performance data is unavailable.</div>;
  const timeline = windowOf(m, range);
  const investigate = () => {
    const { fields, format, label } = views[view];
    const values = fields.map((k) => {
      const samples = timeline.points.flatMap((p) => (p[k] == null ? [] : [p[k]]));
      return `${labels[k]} now ${format(m[k])}, peak ${format(samples.length ? Math.max(...samples) : null)}`;
    });
    start(
      "performance",
      `Investigate ${label}. Available samples in the last ${range} ending ${new Date(m.at).toISOString()}: ${values.join("; ")}.`,
    );
  };
  return (
    <div className={s.monitor}>
      <Tiles metrics={m} stats={stats} view={view} select={select} />
      <section aria-label="Performance history" className={s.panel + " " + c.panel}>
        <div className={c.toolbar}>
          <div className={c.views} role="group" aria-label="Performance metric">
            {(Object.keys(views) as View[]).map((key) => (
              <Button
                density="compact"
                key={key}
                hierarchy={key === view ? "secondary" : "tertiary"}
                aria-pressed={view === key}
                onClick={() => select(key)}
              >
                {views[key].label}
              </Button>
            ))}
          </div>
          <div className={c.ranges} role="group" aria-label="Time range">
            {(Object.keys(ranges) as Range[]).map((r) => (
              <Button
                density="compact"
                hierarchy={range === r ? "secondary" : "tertiary"}
                key={r}
                aria-pressed={range === r}
                onClick={() => setRange(r)}
              >
                {r}
              </Button>
            ))}
          </div>
        </div>
        <Plot key={view + range} timeline={timeline} view={view} />
        <Breakdown m={m} stats={stats} view={view} />
        <div className={s.rule}>
          <Button disabled={busy} hierarchy="tertiary" iconEnd={<Icon name="arrow" />} onClick={investigate}>
            Investigate {views[view].label}
          </Button>
        </div>
        <Processes m={m} />
      </section>
    </div>
  );
}
