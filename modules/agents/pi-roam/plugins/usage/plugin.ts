import {
  arr, bool, int, listOf, method, nullable, num, obj, oneOf, plugin, Server, SessionId, type Static, str,
} from "@earendil-works/pi-roam/v1";

export const usage = plugin("david.usage");
const counts = { input: int(), output: int(), cacheRead: int(), cacheWrite: int(), cost: num() };
const model = { provider: str(), model: str(), ...counts };
export const Lines = arr(obj(model));
export type Line = Static<typeof Lines>[number];
export const columns = { day: str(), session: SessionId, ...model };
export const Daily = obj(columns);
export type Daily = Static<typeof Daily>;

// A worker can report only its own session. Only the owner can read across sessions.
export const Feed = usage.remote("feed", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({ session: SessionId }),
  methods: { report: method(obj({ lines: Lines })) },
});
export const History = usage.remote("history", {
  version: 1, params: { days: int({ min: 1, max: 30 }) }, hostAddress: () => Server(), admission: obj({}),
  state: { rows: listOf(Daily) },
});

const Reading = obj({
  checked: int(), unavailable: bool(), windows: arr(obj({ name: str(), left: num(), reset: nullable(int()) })),
});
export type Reading = Static<typeof Reading>;
export const Limits = usage.remote("limits", {
  version: 2, params: { source: oneOf("codex", "antigravity") }, hostAddress: () => Server(), admission: obj({}),
  state: { reading: nullable(Reading) },
  methods: { refresh: method(obj({ force: bool() })) },
});

export const messages = usage.messages({ en: {
  usage: "Usage", history: "History", limits: "Limits", tokens: "Tokens", cost: "Est. model cost",
  scope: "Model estimates exclude tool charges. The session total below the composer includes them.",
  input: "Input", output: "Output", cacheRead: "Cache read", cacheWrite: "Cache write",
  rate: "Cache hit rate", group: "Group by", range: "Date range",
  costShare: (percent: string) => percent + " of estimated cost",
  tokenShare: (percent: string) => percent + " of tokens",
  model: "Model", provider: "Provider", session: "Session", day: "Date", today: "Today", week: "7 days", month: "30 days",
  empty: "No usage recorded yet.", missing: "Some tokens have no reported price.",
  loading: "Loading…", failed: "Unavailable", stale: "Out of date", refresh: "Refresh limits",
  cli: "CLI accounts may differ from Pi’s sign-ins.", checked: (at: string) => "Checked " + at,
  left: (percent: number) => percent + "% left", resets: (time: string) => "Resets in " + time,
} });
