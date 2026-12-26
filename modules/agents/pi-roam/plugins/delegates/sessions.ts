import {
  checkValue,
  type Ctx,
  int,
  type JsonValue,
  obj,
  opt,
  PI_WORKSPACE,
  type PiRoamPrincipal,
  type PersonId,
  SelectionList,
  type SelectionRow,
  SessionId,
  sessionOf,
  type Static,
  str,
  uuidv7,
  Workspace,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { hashToken, makeWorkspace, OneThing, People, RolePersons, Things } from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { ROOT_MAIN, SessionControl, type SessionSummary, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { delegates, Prompt, Submission, Tasks, Wait } from "./plugin.ts";
import { Store } from "./store.ts";

type Root = Ctx<PiRoamPrincipal>;
const Projects = delegates.selection("projects", { kinds: [Project], depth: "everything", sort: [] });
const Sessions = delegates.selection("sessions", {
  kinds: [SessionWorkspace],
  depth: "everything",
  sort: [{ by: "touchedAt", dir: "desc" }],
});
export const selections = [Projects, Sessions];
const request = str({ min: 1, max: 128 });
export const inputs = {
  list_projects: obj({}),
  list_sessions: obj({ project: opt(WorkspaceId), limit: opt(int({ min: 1, max: 200 })) }),
  start_session: obj({
    project: WorkspaceId,
    prompt: Prompt,
    request_id: request,
    title: opt(str({ min: 1, max: 200 })),
  }),
  send_message: obj({ session: SessionId, prompt: Prompt, request_id: request }),
  get_session: obj({ session: SessionId, submission: opt(Submission), wait_seconds: opt(Wait) }),
  stop_session: obj({ session: SessionId }),
};
type Args<K extends keyof typeof inputs> = Static<(typeof inputs)[K]>;
export type Client = { id: string; name: string };
export class Refused extends Error {}

async function rows(ctx: Root, selection: string) {
  const list = await ctx.get(SelectionList, { workspace: PI_WORKSPACE, selection, screen: uuidv7() });
  const watch = await list.list.watch(ctx);
  watch.start(async () => {});
  try {
    const found = new Map<string, SelectionRow>();
    for (;;) {
      const { rows, moreAfter } = list.list.value;
      for (const row of rows) found.set(row.row, row);
      if (!moreAfter) return [...found.values()];
      await list.more(ctx);
    }
  } finally {
    await watch.stop();
  }
}

async function projects(ctx: Root, local: boolean) {
  const device = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value;
  const projects = [];
  for (const row of await rows(ctx, Projects.name)) {
    const project = row.row as WorkspaceId;
    const location = local ? (await nearestDefaults(project, ctx)).location : null;
    const folder =
      location?.kind === "folder" && location.location.machine === device ? location.location.folder : undefined;
    projects.push({ project, name: row.name, ...(local && folder ? { folder } : {}) });
  }
  return { projects };
}

async function sessions(ctx: Root, local: boolean, { project, limit = local ? Infinity : 50 }: Args<"list_sessions">) {
  const all = (await rows(ctx, Sessions.name)).filter(row => !project || row.parent === project);
  const store = await ctx.get(Store, {});
  const known = await store.known({ sessions: all.map(row => sessionOf(row.row as WorkspaceId)) }, ctx);
  const indexed = new Map(known.map(row => [row.session, row]));
  const sessions = [];
  for (const row of all) {
    const session = sessionOf(row.row as WorkspaceId);
    const stored = indexed.get(session);
    const delegated = !!stored && stored.project === row.parent;
    if (!local && !delegated) continue;
    const summary = row.summary as SessionSummary | null;
    sessions.push({
      session,
      project: row.parent,
      name: row.name,
      state: summary?.run ?? "idle",
      attention: row.attention,
      updated: row.touchedAt,
      ...(local ? { delegated } : {}),
      submission: delegated ? stored.latest || null : null,
    });
    if (sessions.length === limit) break;
  }
  return { sessions };
}

async function delegated(ctx: Root, session: SessionId) {
  const [record] = await (await ctx.get(Store, {})).known({ sessions: [session] }, ctx);
  if (!record) throw new Refused("Unknown delegated session");
  const { info } = await ctx.get(Workspace, { workspace: session });
  const row = info.value;
  if (!row.present || row.kind !== SessionWorkspace.name || row.parent !== record.project) {
    throw new Refused("Delegated session has moved or ended");
  }
  return record;
}

async function dispatch(
  ctx: Root,
  person: PersonId,
  client: Client,
  op: string,
  args: Args<"start_session"> | Args<"send_message">,
) {
  if (!args.prompt.trim()) throw new Refused("Provide a nonempty prompt");
  const store = await ctx.get(Store, {});
  const key = hashToken(JSON.stringify([client.id, op, args.request_id]));
  let session: SessionId;
  if ("project" in args) {
    const { project, title, prompt } = args;
    const { info } = await ctx.get(Workspace, { workspace: project });
    if (!info.value.present || info.value.kind !== Project.name) throw new Refused("Expected a live Coding project");
    const fingerprint = hashToken(JSON.stringify([project, title, prompt]));
    const prior = await store.reserve({ key, project, fingerprint }, ctx);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Refused("Request ID already used with different arguments");
      if (!prior.session)
        throw new Refused("Launch pending or interrupted. Inspect Pi before starting another session.");
      session = prior.session;
    } else {
      const made = await makeWorkspace(
        await ctx.get(Things, {}),
        SessionWorkspace,
        {
          workspace: project,
          name: title ?? "Delegated task",
          by: { kind: "person", person },
          input: { shared: false, nameFromFirstMessage: !title },
        },
        ctx,
      );
      session = sessionOf(made.workspace);
      await store.bind({ key, session }, ctx);
    }
  } else session = args.session;
  await delegated(ctx, session);
  const tasks = await ctx.get(Tasks, { session });
  const submission = await tasks.submit({ name: client.name, key, text: args.prompt }, ctx);
  if (submission < 0) throw new Refused("Request ID already used with different arguments");
  if (!submission) throw new Refused("Session busy. Nothing queued. Wait for it to finish before sending again.");
  await store.record({ session, submission }, ctx);
  return { session, submission, request_id: args.request_id };
}

// The caller supplies only the operation and its arguments. The transport supplies the identity.
export async function invoke(ctx: Root, client: Client, op: string, args: unknown): Promise<JsonValue> {
  if (!Object.hasOwn(inputs, op) || checkValue(inputs[op as keyof typeof inputs], args))
    throw new Refused("Invalid operation or arguments");
  const people = await ctx.get(RolePersons, { workspace: PI_WORKSPACE });
  const owner = await (await ctx.get(People, {})).owner({}, ctx);
  if (people.persons.value.length !== 1 || people.persons.value[0] !== owner.person)
    throw new Refused("Delegates requires a single owner");
  switch (op) {
    case "list_projects":
      return projects(ctx, client.id === "local");
    case "list_sessions":
      return sessions(ctx, client.id === "local", args as Args<"list_sessions">);
    case "start_session":
    case "send_message":
      return dispatch(ctx, owner.person, client, op, args as Args<"start_session"> | Args<"send_message">);
    case "get_session": {
      const { session, submission, wait_seconds: wait = 0 } = args as Args<"get_session">;
      const record = await delegated(ctx, session);
      const id = submission ?? record.latest;
      if (!id) throw new Refused("No submission yet. Retry the original request.");
      const result = await (await ctx.get(Tasks, { session })).inspect({ submission: id, wait }, ctx);
      return { session, ...result };
    }
    case "stop_session": {
      const { session } = args as Args<"stop_session">;
      await delegated(ctx, session);
      const control = await ctx.get(SessionControl, { session });
      return { session, ...(await control.stop({ conversation: ROOT_MAIN }, ctx)) };
    }
    default:
      throw new Refused("Unknown operation");
  }
}
