import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { isAbsolute, join, relative } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";

const help = `Usage: roam <command> [--json]
  projects                         List Coding projects
  sessions [project] [--delegated] List Pi sessions, newest first
  start <project> <prompt>         Start a private session and print its ID
  send <session> <prompt>          Submit a follow-up when idle
  show <session> [submission]      Show the latest or a specific delegated reply
  wait <session> [submission]      Wait for that reply
  stop <session>                   Stop the current main conversation, including manual work

Send, show, wait and stop apply to delegated sessions only.
A project is an ID, a name, or a local directory such as .
Use - for a prompt on stdin. Add --wait to start or send to print the reply.
Use --title for start, --request-id for safe retries, --dir for a Pi data directory.`;

// Pi Roam 1.12's private control socket takes one JSON line per connection. Never send a
// prompt to an HTTP fallback or ask pi-roam to start a new instance on connection failure.
async function call(dir, op, args = {}) {
  const socket = createConnection(join(dir, "server.sock"));
  socket.setTimeout(60_000, () => socket.destroy(new Error("Timed out waiting for Pi Roam")));
  socket.setEncoding("utf8");
  socket.write(JSON.stringify({ kind: "command", name: "david.delegates", args: { op, args } }) + "\n");
  let line = "";
  for await (const chunk of socket) line += chunk;
  const reply = JSON.parse(line);
  if (reply.kind === "unknown") throw new Error("Enable Delegates in Pi Roam and apply the plugin");
  if (reply.kind !== "answer") throw new Error(reply.error ?? `Pi Roam: ${reply.kind}`);
  return reply.value;
}

function projectId(projects, selector) {
  let matches = projects.filter(p => p.project === selector);
  if (!matches.length && !selector.startsWith(".") && !isAbsolute(selector)) {
    matches = projects.filter(p => p.name.toLowerCase() === selector.toLowerCase());
  }
  if (!matches.length) {
    let path;
    try {
      path = realpathSync.native(selector);
    } catch {
      throw new Error("Unknown project. See roam projects.");
    }
    let best = -1;
    for (const project of projects) {
      if (!project.folder) continue;
      let root;
      try {
        root = realpathSync.native(project.folder);
      } catch {
        continue;
      }
      const below = relative(root, path);
      if (below === ".." || below.startsWith("../") || root.length < best) continue;
      if (root.length > best) matches = [];
      best = root.length;
      matches.push(project);
    }
  }
  if (matches.length !== 1) throw new Error("Expected one matching project. Use its ID from roam projects.");
  return matches[0].project;
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      json: { type: "boolean" },
      wait: { type: "boolean" },
      delegated: { type: "boolean" },
      title: { type: "string" },
      "request-id": { type: "string" },
      dir: { type: "string" },
    },
  });
  const [command, target, arg] = positionals;
  if (values.help || !command) return console.log(help);
  const writing = command === "start" || command === "send";
  const arity = { projects: [0], sessions: [0, 1], start: [2], send: [2], show: [1, 2], wait: [1, 2], stop: [1] };
  if (
    !Object.hasOwn(arity, command) ||
    !arity[command].includes(positionals.length - 1) ||
    (values.delegated && command !== "sessions") ||
    (values.title !== undefined && command !== "start") ||
    (!writing && (values.wait || values["request-id"] !== undefined))
  ) {
    throw new Error("Invalid arguments. See roam --help.");
  }
  const dir = values.dir ?? JSON.parse(execFileSync("pi-roam", ["paths", "--json"], { encoding: "utf8" })).data;
  const invoke = (op, args) => call(dir, op, args);
  const project = async () => projectId((await invoke("list_projects")).projects, target);
  function print(data, text) {
    console.log(values.json ? JSON.stringify(data) : stripVTControlCharacters(text));
  }
  if (command === "projects") {
    const result = await invoke("list_projects");
    return print(result, result.projects.map(p => `${p.project}\t${p.name}\t${p.folder ?? ""}`).join("\n"));
  }
  if (command === "sessions") {
    const result = await invoke("list_sessions", target ? { project: await project() } : {});
    const sessions = values.delegated ? result.sessions.filter(s => s.delegated) : result.sessions;
    const lines = sessions.map(s => `${s.session}\t${s.state}\t${s.name}`);
    return print({ sessions }, lines.join("\n") || "No matching sessions.");
  }
  if (command === "stop") {
    const result = await invoke("stop_session", { session: target });
    return print(result, result.stopped ? "Stopped" : "Already idle");
  }
  let task;
  if (writing) {
    const prompt = arg === "-" ? readFileSync(0, "utf8") : arg;
    const request_id = values["request-id"] ?? randomUUID();
    const start = command === "start";
    const destination = start ? { project: await project(), title: values.title } : { session: target };
    try {
      task = await invoke(start ? "start_session" : "send_message", { ...destination, prompt, request_id });
    } catch (error) {
      throw new Error(`${error.message} (request ID: ${request_id})`);
    }
    if (!values.wait) return print(task, task.session);
  } else {
    task = { session: target, submission: arg === undefined ? undefined : Number(arg) };
  }
  const wait = command === "wait" || values.wait;
  for (;;) {
    const result = await invoke("get_session", {
      session: task.session,
      submission: task.submission,
      wait_seconds: wait ? 15 : 0,
    });
    // Pin the first observed task. Another client can submit a new one between polls.
    task.submission = result.submission;
    if (wait && result.state === "working") continue;
    if (result.state === "failed" || result.state === "stopped") process.exitCode = 1;
    return print({ ...task, ...result }, result.answer ?? result.state);
  }
}

main().catch(error => {
  console.error(`roam: ${stripVTControlCharacters(error.message)}`);
  process.exitCode = 1;
});
