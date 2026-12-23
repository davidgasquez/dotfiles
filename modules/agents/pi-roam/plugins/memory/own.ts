import { arr, bool, int, method, obj, oneOf, opt, Server, SessionId, type Static, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { MessagesId } from "@earendil-works/pi-roam/v1/agent-to-agent";
import { memory } from "./plugin.ts";

const limit = opt(int({ min: 1, max: 20 }));
const offset = opt(int({ min: 0, max: 2147483647 }));
const role = oneOf("user", "assistant");
const filters = {
  scope: opt(oneOf("all", "live", "archived")), project: opt(WorkspaceId), role: opt(role),
  since: opt(int({ min: 0 })), before: opt(int({ min: 0 })), limit, offset,
};
const thread = { session: SessionId, name: str(), archived: bool(), project: opt(WorkspaceId) };
const message = { conversation: str(), entry: int(), role, at: int() };
export const List = obj(filters);
export const Threads = arr(obj({ ...thread, at: int() }));
export const Search = obj({ ...filters, query: str({ min: 1, max: 300 }), session: opt(SessionId) });
export const Hits = arr(obj({ ...thread, ...message, snippet: str() }));
export const Read = obj({ session: SessionId, conversation: opt(str({ max: 200 })), from: opt(int({ min: 1 })),
  around: opt(int({ min: 0, max: 5 })), offset, limit });
export const Page = arr(obj({ ...message, text: str(), nextOffset: opt(int()) }));
export type List = Static<typeof List>;
export type Threads = Static<typeof Threads>;
export type Thread = Omit<Threads[number], "session" | "at">;
export type Search = Static<typeof Search>;
export type Read = Static<typeof Read>;
export type Hits = Static<typeof Hits>;
export type Page = Static<typeof Page>;

export const Memory = memory.remote("threads", {
  version: 1, params: { network: MessagesId }, hostAddress: () => Server(),
  admission: obj({ session: SessionId }),
  methods: { list: method(List, Threads), search: method(Search, Hits), read: method(Read, Page) },
});
