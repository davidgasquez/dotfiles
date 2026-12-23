import { type Ctx, forbidden, type PiRoamPrincipal, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, type ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { type LocationChoice, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { actionPrompt } from "./actions-prompts.ts";
import { ACTION_INFO, type Action, type ActionTarget } from "./actions-types.ts";
import { PROJECT } from "./scope.ts";

/** Called after owner admission. Pin the verified project location rather than re-reading mutable defaults. */
export async function launch(
  runtime: ServerRuntime,
  ctx: Ctx<PiRoamPrincipal>,
  action: Action,
  detail: string,
  requestId: string,
  created: (session: SessionId) => Promise<void>,
  location: Extract<LocationChoice, { kind: "folder" }>,
  target: ActionTarget = "helix",
): Promise<SessionId> {
  const principal = ctx.principal;
  if (principal?.kind !== "person" || principal.signIn === undefined) {
    throw forbidden("Only a signed-in person can launch NixOS maintenance.");
  }
  const text = actionPrompt(action, detail, target);
  const by = { kind: "person", person: principal.person } as const;
  const { workspace } = await makeWorkspace(
    await ctx.get(Things, {}),
    SessionWorkspace,
    {
      workspace: PROJECT,
      name: `NixOS · ${target} · ${ACTION_INFO[action].title}`,
      input: { shared: false, location },
      by,
    },
    ctx,
  );
  const session = sessionOf(workspace);
  // Retain a link to the private session even when starting its worker or sending fails.
  await created(session);
  await runtime.host.root(async (root) => {
    const control = await root.get(SessionControl, { session });
    await control.send({ text, author: { ...by, name: principal.name }, requestId }, root);
  }, ctx);
  return session;
}
