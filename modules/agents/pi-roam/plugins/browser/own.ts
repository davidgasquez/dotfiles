import { arr, int, lit, method, obj, oneOf, opt, Server, SessionId, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { browser } from "./plugin.ts";

export const Empty = obj({});
const page = str({ min: 1, max: 80 });
const snapshot = str({ min: 1, max: 80 });
const ref = str({ min: 1, max: 80 });
export const Tabs = arr(obj({ page, title: str(), url: str() }));
export const Inspect = obj({ page, find: opt(str({ max: 200 })), cursor: opt(int({ min: 0 })) });
export const View = obj({ snapshot, text: str(), next: opt(int()) });
export const Act = obj({ page, snapshot, action: union([
  obj({ kind: oneOf("navigate", "new"), url: str({ min: 1, max: 4096 }) }),
  obj({ kind: lit("back") }),
  obj({ kind: oneOf("click", "hover"), ref }),
  obj({ kind: oneOf("fill", "select"), ref, value: str({ max: 16000 }) }),
  obj({ kind: lit("press"), key: oneOf("Enter", "Tab", "Shift+Tab", "Escape", "Space", "Backspace", "Delete", "Home", "End",
    "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"), ref: opt(ref) }),
  obj({ kind: lit("scroll"), dy: int({ min: -10000, max: 10000 }) }),
  obj({ kind: lit("wait"), text: str({ min: 1, max: 500 }) }),
]) });
export const Screenshot = obj({ page });
export const Picture = obj({ type: lit("image"), mimeType: lit("image/jpeg"), data: str({ max: 3_000_000 }) });
export type Results = {
  connect: Static<typeof Tabs>; inspect: Static<typeof View>; act: Static<typeof Tabs>; screenshot: Static<typeof Picture>;
};

// Chord admits a worker with its own session. Callers can't supply a session, executable or endpoint.
export const Chrome = browser.remote("chrome", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({ session: SessionId }),
  methods: {
    connect: method(Empty, Tabs), inspect: method(Inspect, View), act: method(Act, Tabs),
    screenshot: method(Screenshot, Picture), disconnect: method(Empty, Empty),
  },
});
