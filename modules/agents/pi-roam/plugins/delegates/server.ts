import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { Http, ServerCommands, ServerRuntime, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { Auth, serveAuth } from "./auth.ts";
import { oauthRoutes, unauthorized } from "./oauth.ts";
import { delegates, MCP_PATH } from "./plugin.ts";
import { respond } from "./protocol.ts";
import { invoke, selections } from "./sessions.ts";
import { serveStore } from "./store.ts";

export default defineFacet(host => {
  serveStore(host);
  serveAuth(host);
  serveSelections(host, selections);
  contribute(host, delegates.id("commands"), self => {
    const runtime = self.registry(ServerRuntime);
    const auth = self.get(Auth, {});
    self.contribute(ServerCommands, {
      name: delegates.name,
      run: (ctx, input) => {
        if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.op !== "string")
          throw new Error("Expected a roam command");
        const { op, args } = input;
        return runtime.value.host.root(root => invoke(root, { id: "local", name: "CLI" }, op, args), ctx);
      },
    });
    // Check credentials here, not in Pi's global authenticators. No dashboard cookie or
    // relay identity grants MCP access and neither credential works on any other route.
    self.contribute(Http, {
      routes: {
        ...oauthRoutes,
        [`GET ${MCP_PATH}`]: {
          public: true,
          handler: async () => ({ kind: "error", status: 405, headers: { Allow: "POST" } }),
        },
        [`POST ${MCP_PATH}`]: {
          public: true,
          handler: async (request, ctx) => {
            if (request.provenance.kind === "relayed" || request.headers.has("origin"))
              return { kind: "error", status: 403 };
            const token = /^Bearer (dl[ag]_[a-zA-Z0-9_-]{43,59})$/i.exec(
              request.headers.get("authorization") ?? "",
            )?.[1];
            const client = token && (await auth.authenticate({ token, origin: request.origin }, ctx));
            if (!client) return unauthorized(request);
            return runtime.value.host.root(root => respond(request, root, client), ctx);
          },
        },
      },
    });
  });
});
