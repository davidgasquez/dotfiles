import { plugin } from "@earendil-works/pi-roam/v1";

export const nixos = plugin("david.nixos");
export const messages = nixos.messages({
  en: {
    title: "NixOS Control Center",
    read: "Monitor this system",
    manage: "Start maintenance and manage recommendations",
    suggest: "Suggest maintenance",
  },
});
