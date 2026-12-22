import { plugin } from "@earendil-works/pi-roam/v1";

export const projectIcons = plugin("david.project-icons");
export const messages = projectIcons.messages({
  en: {
    change: "Change icon…",
    title: (name: string) => "Icon for " + name,
    custom: "Paste an emoji or symbol",
    invalid: "Enter one emoji or symbol.",
    use: "Use icon",
    reset: "Automatic",
    image: "Choose file…",
    badImage: "Choose a valid SVG or PNG up to 2 MB.",
    uploading: "Reading image…",
    notSaved: "Browser storage is full or unavailable. Changed for this page only.",
    local: "Saved in this browser only.",
  },
});
