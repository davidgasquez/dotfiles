import { plugin } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";

export const web = plugin("local.web");
export const tools = ["search", "fetch"] as const;
export const WebTools = web.thing("tools", toolSwitches(tools, "Web"));
