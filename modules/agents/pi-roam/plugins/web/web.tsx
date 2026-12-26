import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, PublicIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { tools, web, WebTools } from "./plugin.ts";

const labels = web.messages({ en: {
  title: "Web", hidden: "Agents here and below have no web tools.",
  search: "Search with OpenAI Codex", fetch: "Read public pages",
  note: "Search uses the conversation’s OpenAI Codex model and counts toward its usage. Defuddle reads public pages without cookies and may contact third-party APIs.",
} });

export default defineFacet((_host, self) => {
  self.contribute(Translations, labels.translations);
  switchesPage(self, WebTools, {
    makeRow: CheckRow, title: labels.message("title"), icon: PublicIcon, switches: tools,
    note: labels.message("note"), hiddenLine: labels.message("hidden"),
    labels: { search: { label: labels.message("search") }, fetch: { label: labels.message("fetch") } },
  });
});
