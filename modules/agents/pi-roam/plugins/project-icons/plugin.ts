import { bool, method, nullable, obj, PersonId, plugin, Server, str, WorkspaceId } from "@earendil-works/pi-roam/v1";

export const projectIcons = plugin("david.project-icons");
const Icon = nullable(str({ max: 65535 }));
export const Choice = obj({ chosen: bool(), icon: Icon });
export const Update = obj({ icon: Icon, importing: bool() });
export const Icons = projectIcons.remote("icons", {
  version: 1, params: { workspace: WorkspaceId }, hostAddress: () => Server(),
  admission: obj({ person: PersonId }), state: { choice: Choice },
  methods: { save: method(Update) },
});

export const messages = projectIcons.messages({
  en: {
    change: "Change icon…",
    title: (name: string) => "Icon for " + name,
    custom: "Emoji or symbol",
    invalid: "Enter one emoji or symbol.",
    use: "Use icon",
    reset: "Automatic",
    image: "Choose file…",
    badImage: "Choose a valid SVG or PNG up to 2 MB.",
    uploading: "Reading image…",
    notSaved: "Couldn’t save your icon. Try again.",
    synced: "Syncs across your devices.",
  },
});
