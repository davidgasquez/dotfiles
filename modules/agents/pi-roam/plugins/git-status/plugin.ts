import { bool, int, method, obj, plugin, Server, type Static, WorkspaceId } from "@earendil-works/pi-roam/v1";

export const gitStatusPlugin = plugin("david.git-status");
const Counts = obj({ files: int(), added: int(), removed: int(), partial: bool() });
export type Counts = Static<typeof Counts>;

export const Status = gitStatusPlugin.remote("status", {
  version: 1,
  params: { workspace: WorkspaceId },
  hostAddress: () => Server(),
  admission: obj({}),
  methods: { read: method(obj({}), Counts) },
});
