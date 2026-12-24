import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { agentTool, defineFacet } from "@earendil-works/pi-roam/v1";
import { defineExtension, section } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { inlineWidgets } from "./plugin.ts";

const make = agentTool(WidgetKind.name, "make");

export default defineFacet((_host, self) => {
  self.contribute(HarnessPlugins, [defineExtension({
    name: inlineWidgets.id("placement"),
    sections: [section("inline-widgets", ({agent}) => {
      const diagrams = "For architecture, workflows, relationships and sequences, prefer fenced `mermaid` diagrams over ASCII art. " +
        "Pi Roam renders them natively. Prefer vertical layouts for chat readability.";
      if (!agent.callable.some(tool => tool.name === make)) return diagrams;
      return diagrams + "\n" +
        "For an interactive chart or small visual within your answer, use " + make + " in this session. " +
        "Use compact responsive HTML, natural height (no vh), local JS only, no pi.* APIs. Match the chat theme by default: " +
        "transparent body, inherit fonts, style through var(--pi-bg), --pi-surface, --pi-fill, --pi-border, --pi-text, --pi-muted, --pi-font, --pi-link, --pi-scheme, " +
        "--pi-accent, --pi-on-accent, --pi-good, --pi-warn, --pi-bad and --pi-chart-1 through --pi-chart-10. " +
        "These CSS variables arrive when the preview connects; for canvas redraw on window's pi-theme event. Avoid hardcoded palettes unless requested. " +
        "Instead of opening a pane, " +
        "put a fenced widget block between paragraphs, replacing UUID and VERSION with the returned widget and version:\n" +
        "```widget\nUUID@VERSION\n```\nUse the normal separate widget view for saved/shared state or agent messaging.";
    })],
  })]);
});
