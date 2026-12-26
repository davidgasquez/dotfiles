import { bool, method, obj, oneOf, Server, str } from "@earendil-works/pi-roam/v1";
import { delegates } from "./plugin.ts";

export const ClientName = oneOf("Grok Bot", "ChatGPT");
export const Connections = obj({ grok: bool(), chatgpt: bool() });
export const Access = delegates.remote("access", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  state: { connections: Connections },
  methods: { connect: method(obj({ name: ClientName }), str()), disconnect: method(obj({ name: ClientName })) },
});
