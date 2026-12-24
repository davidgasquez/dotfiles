import { plugin } from "@earendil-works/pi-roam/v1";

export const sidebarPlugin = plugin("david.sidebar");

export const messages = sidebarPlugin.messages({
  en: { newSession: (name: string) => "New session: " + name },
});
