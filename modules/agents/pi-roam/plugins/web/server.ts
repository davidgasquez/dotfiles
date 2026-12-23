import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { tools, web, WebTools } from "./plugin.ts";

const switches = web.thingValue(WebTools, "switches", switchesValue(tools));
export default defineFacet(host => serveToolSwitches(host, WebTools, tools, switches));
