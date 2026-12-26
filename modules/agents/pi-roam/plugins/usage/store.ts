import {
  type FacetHost, gte, json, method, obj, type PiRoamPrincipal, queries, query, SessionId, str,
} from "@earendil-works/pi-roam/v1";
import { loadProvider } from "@earendil-works/pi-roam/v1/server";
import { columns, Daily, type Line, Lines, usage } from "./plugin.ts";

// An empty snapshot matters: it distinguishes a session we saw start from one with undated prior usage.
const Seen = usage.table("seen", {
  version: 1, columns: { session: SessionId, lines: json(Lines, { version: 1 }) }, key: ["session"],
});
const Days = usage.table("days", { version: 1, columns, key: ["day", "session", "provider", "model"] });
export const Store = usage.local("store", {
  version: 1, params: {}, members: {
    rows: queries(Daily, { since: obj({ day: str() }) }),
    report: method(obj({ session: SessionId, lines: Lines })),
  },
});

// Calendar days on the Pi, including across daylight saving changes.
export function dayOf(date = new Date(), days = 1) {
  date = new Date(date.getFullYear(), date.getMonth(), date.getDate() - days + 1);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

const fields = ["input", "output", "cacheRead", "cacheWrite", "cost"] as const;
export function growth(line: Line, before?: Line) {
  const delta = { ...line };
  for (const key of fields) delta[key] -= before?.[key] ?? 0;
  // Rebase a restored or rewound ledger, never subtract past spend.
  if (fields.some(k => delta[k] < 0) || fields.every(k => delta[k] === 0)) return;
  return delta;
}

// agy reports counts, not prices. Use Pi's bundled base API rates only for exact model IDs.
// Apply them to new tokens, not the lifetime snapshot: a price change must not reprice yesterday.
async function catalog() {
  const providers = await Promise.all(["google", "anthropic"].map(id => loadProvider(id).catch(() => undefined)));
  return new Map(providers.flatMap(p => p?.getModels() ?? []).map(m => [m.id, m.cost]));
}

export function serveStore(host: FacetHost<PiRoamPrincipal>) {
  let prices: ReturnType<typeof catalog> | undefined;
  host.serve(Store, (_params, self) => {
    const seen = self.table(Seen);
    const days = self.table(Days);
    return {
      rows: self.queries(days, { map: row => row }, {
        since: ({ day }: { day: string }) => query(Days).where(row => gte(row.day, day)),
      }),
      report: async ({ session, lines }, ctx) => {
        const day = dayOf();
        const needsRates = lines.some(l => /^(gemini|claude)-/.test(l.model));
        const rates = needsRates ? await (prices ??= catalog()) : undefined;
        return self.tx(async tx => {
          const last = await tx.get(seen, { session });
          tx.put(seen, { session, lines });
          if (!last) return null;
          for (const line of lines) {
            const { provider, model } = line;
            const delta = growth(line, last.lines.find(l => l.provider === provider && l.model === model));
            if (!delta) continue;
            const rate = rates?.get(model);
            if (!delta.cost && rate) {
              delta.cost = (delta.input * rate.input + delta.output * rate.output +
                delta.cacheRead * rate.cacheRead + delta.cacheWrite * rate.cacheWrite) / 1e6;
            }
            const previous = await tx.get(days, { day, session, provider, model });
            if (previous) for (const key of fields) delta[key] += previous[key];
            tx.put(days, { day, session, ...delta });
          }
          return null;
        }, ctx);
      },
    };
  });
}
