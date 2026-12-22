import { arr, int, method, obj, oneOf, opt, Server, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { MessagesId } from "@earendil-works/pi-roam/v1/agent-to-agent";
import { memory } from "./plugin.ts";

const limit = opt(int({ min: 1, max: 20 }));
const offset = opt(int({ min: 0, max: 2147483647 }));
const thread = { session: SessionId, name: str() };
const message = { conversation: str(), entry: int(), role: oneOf("user", "assistant"), at: int() };
export const List = obj({ limit, offset });
export const Threads = arr(obj({ ...thread, at: int() }));
export const Search = obj({ query: str({ min: 1, max: 300 }), session: opt(SessionId), limit, offset });
export const Hits = arr(obj({ ...thread, ...message, snippet: str() }));
export const Read = obj({ session: SessionId, conversation: opt(str({ max: 200 })), from: opt(int({ min: 1 })), offset, limit });
export const Page = arr(obj({ ...message, text: str(), nextOffset: opt(int()) }));
export type Search = Static<typeof Search>;
export type Read = Static<typeof Read>;
export type Hits = Static<typeof Hits>;
export type Page = Static<typeof Page>;

export const Memory = memory.remote("threads", {
  version: 1, params: { network: MessagesId }, hostAddress: () => Server(),
  admission: obj({ session: SessionId }),
  methods: { list: method(List, Threads), search: method(Search, Hits), read: method(Read, Page) },
});
