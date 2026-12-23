import { plugin } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";

export const browser = plugin("david.browser");
export const tools = ["connect", "inspect", "act", "screenshot", "disconnect"] as const;
export const ChromeTools = browser.thing("tools", toolSwitches(tools, "Chrome"));
