import { bool, bytes, method, obj, Server } from "@earendil-works/pi-roam/v1";
import { browser } from "./plugin.ts";

// Only the owner page can send a new value. The read side is just a status light.
export const SaveToken = obj({ value: bytes({ min: 1, max: 256 }) });
export const Pairing = browser.remote("pairing", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
  state: { paired: bool() }, methods: { save: method(SaveToken), remove: method(obj({})) },
});

// Accept either the token or the exact assignment copied by Playwright Extension.
export function tokenFrom(input: string) {
  const value = input.trim().replace(/^PLAYWRIGHT_MCP_EXTENSION_TOKEN=/, "");
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}
