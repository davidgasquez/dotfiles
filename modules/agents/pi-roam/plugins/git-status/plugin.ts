import { int, method, obj, oneOf, plugin, Server, type Static, WorkspaceId } from "@earendil-works/pi-roam/v1";

export const gitStatusPlugin = plugin("david.git-status");
const Counts = obj({
  files: int(), added: int(), removed: int(),
  coverage: oneOf("complete", "filesOnly", "truncated"),
});
export type Counts = Static<typeof Counts>;

export const Status = gitStatusPlugin.remote("status", {
  version: 2,
  params: { workspace: WorkspaceId },
  hostAddress: () => Server(),
  admission: obj({}),
  methods: { read: method(obj({}), Counts) },
});

export const messages = gitStatusPlugin.messages({
  en: {
    files: (files: string, count: number) => files + (count === 1 ? " file" : " files"),
    changed: (files: number) => files + (files === 1 ? " changed file" : " changed files"),
    truncated: (changed: string) => "At least " + changed,
    totals: (changed: string, added: number, removed: number) => changed + ", " + added + " lines added, " + removed + " removed",
  },
});
