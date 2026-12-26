import { allow, constant, defineFacet, deny, invalid, keyed, method, obj, str } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callerOfPrincipal, givesTo, WorkspaceKindOf } from "@earendil-works/pi-roam/v1/server";
import { trackUpdate } from "./diagnostics.ts";
import { parseChoice } from "./icons.ts";
import { Choice, Icons, ProjectDefault, projectIcons, Update } from "./plugin.ts";

const Saved = projectIcons.document("saved", {
  version: 1, keyed: true, persist: true, schema: Choice,
  initial: () => ({ chosen: false, icon: null }), checkpointWhen: () => true,
});
const Store = projectIcons.local("store", {
  version: 3, params: {},
  members: {
    choices: keyed(Choice),
    put: method(obj({ key: str(), update: Update })),
  },
});

export default defineFacet(host => {
  host.serve(Store, (_params, self) => {
    const choices = self.document(Saved);
    return {
      choices,
      put: ({ key, update }, ctx) => self.tx(async tx => {
        const icon = parseChoice(update.icon);
        if (icon === undefined) throw invalid("args", "Invalid project icon");
        const draft = await tx.draft(choices, key);
        draft.chosen = true;
        draft.icon = icon;
        return null;
      }, ctx),
    };
  });

  host.serve(ProjectDefault, ({ workspace }, _principal, _admitted, self) => {
    const store = self.get(Store, {});
    return { set: (update, ctx) => store.put({ key: workspace, update }, ctx) };
  }, {
    admit({ workspace }, principal, self) {
      const no = deny("Setting the project icon requires Rename access to a Coding project.");
      if (principal.kind !== "worker") return constant(no);
      const yes = allow({});
      const kind = self.get(WorkspaceKindOf, { workspace }).kind;
      const answers = givesTo(self, workspace, callerOfPrincipal(principal));
      return self.derive([kind, answers], ([of, given]) =>
        of === Project.name && Object.hasOwn(given, workspace) && given[workspace]!.ticks.includes("rename") ? yes : no);
    },
  });

  host.serve(Icons, ({ workspace }, _principal, { person }, self) => {
    const store = self.get(Store, {});
    const key = `${person}:${workspace}`;
    return {
      choice: store.choices.at(key),
      shared: store.choices.at(workspace),
      save: (update, ctx) => trackUpdate("save_personal", ctx, () => store.put({ key, update }, ctx)),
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
