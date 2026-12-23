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
