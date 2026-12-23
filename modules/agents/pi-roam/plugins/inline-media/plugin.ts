import { agentKind, agentTool, plugin } from "@earendil-works/pi-roam/v1";

export const inlineMedia = plugin("david.inline-media");
export const namespace = agentKind(inlineMedia.name);
export const show = agentTool(inlineMedia.name, "show");
