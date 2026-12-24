import { allow, constant, defineFacet, deny, invalid, keyed, method, obj, PersonId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { callerOfPrincipal, givesTo } from "@earendil-works/pi-roam/v1/server";
import { parseChoice } from "./icons.ts";
import { Choice, Icons, projectIcons, Update } from "./plugin.ts";

const Saved = projectIcons.document("saved", {
  version: 1, keyed: true, persist: true, schema: Choice,
  initial: () => ({ chosen: false, icon: null }), checkpointWhen: () => true,
});
const Store = projectIcons.local("store", {
  version: 1, params: {},
  members: {
    choices: keyed(Choice),
    put: method(obj({ person: PersonId, workspace: WorkspaceId, update: Update })),
  },
});

export default defineFacet(host => {
  host.serve(Store, (_params, self) => {
    const choices = self.document(Saved);
    return {
      choices,
      put: ({ person, workspace, update }, ctx) => self.tx(async tx => {
        const icon = parseChoice(update.icon);
        if (icon === undefined) throw invalid("args", "Invalid project icon");
        const draft = await tx.draft(choices, `${person}:${workspace}`);
        // A late browser import must never undo a pick, even a reset to Automatic.
        if (!update.importing || !draft.chosen) {
          draft.chosen = true;
          draft.icon = icon;
        }
        return null;
      }, ctx),
    };
  });

  host.serve(Icons, ({ workspace }, _principal, { person }, self) => {
    const store = self.get(Store, {});
    return {
      choice: store.choices.at(`${person}:${workspace}`),
      save: (update, ctx) => store.put({ person, workspace, update }, ctx),
    };
  }, {
    admit({ workspace }, principal, self) {
      const no = deny("Project icons require access to this workspace.");
      if (principal.kind !== "person") return constant(no);
      const yes = allow({ person: principal.person });
      const answers = givesTo(self, workspace, callerOfPrincipal(principal));
      return self.derive([answers], ([given]) => Object.hasOwn(given, workspace) ? yes : no);
    },
  });
});
