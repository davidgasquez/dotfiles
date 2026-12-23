import { method, nul, obj, plugin, Server, union, WorkspaceId } from "@earendil-works/pi-roam/v1";

export const sessionKeys = plugin("david.sessionkeys");

export const messages = sessionKeys.messages({ en: {
  next: "Next session", previous: "Previous session", copy: "Copy",
  project: "Open project requested by the desktop",
  scratch: "New session without a project",
  archive: "Archive current session immediately",
  copyFailed: "Could not copy the mention. Drag the session into the message instead.",
} });

export const DesktopProject = sessionKeys.remote("desktop-project", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
  methods: { take: method(obj({}), union([WorkspaceId, nul()])) },
});
