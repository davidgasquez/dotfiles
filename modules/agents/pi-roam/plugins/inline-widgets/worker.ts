import { defineFacet } from "@earendil-works/pi-roam/v1";
import { defineExtension, section } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { inlineWidgets } from "./plugin.ts";

export default defineFacet((_host, self) => {
  self.contribute(HarnessPlugins, [defineExtension({
    name: inlineWidgets.id("placement"),
    sections: [section("inline-widgets", ({agent}) => {
      if (!agent.callable.some(tool => tool.name === "pi__html_widgets__widget__make")) return;
      return "For an interactive chart or small visual within your answer, use pi__html_widgets__widget__make in this session. " +
        "Use compact responsive HTML, natural height (no vh), local JS only, no pi.* APIs. Match the chat theme by default: " +
        "transparent body, inherit fonts, style through var(--pi-bg), --pi-surface, --pi-fill, --pi-border, --pi-text, --pi-muted, " +
        "--pi-accent, --pi-on-accent, --pi-good, --pi-warn, --pi-bad and --pi-chart-1 through --pi-chart-10. " +
        "These CSS variables arrive after load; for canvas redraw on window's pi-theme event. Avoid hardcoded palettes unless requested. " +
        "Instead of opening a pane, " +
        "put a fenced widget block between paragraphs, replacing UUID and VERSION with the returned widget and version:\n" +
        "```widget\nUUID@VERSION\n```\nUse the normal separate widget view for saved/shared state or agent messaging.";
    })],
  })]);
});
