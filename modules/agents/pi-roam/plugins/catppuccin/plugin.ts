import { plugin } from "@earendil-works/pi-roam/v1";

export const catppuccinPlugin = plugin("david.catppuccin");
export const themeMessages = catppuccinPlugin.messages({
  en: {
    archive: "Archive",
    archiveSession: (name: string) => "Archive " + name,
    unread: "Done, unread",
  },
});
