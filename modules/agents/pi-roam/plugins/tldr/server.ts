import {
  allow, constant, defineFacet, deny, keyed, method, obj, PersonId, type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { Config, defaults, Selection, Settings } from "./config.ts";
import { tldr } from "./plugin.ts";

const Saved = tldr.document("preferences", {
  version: 1, keyed: true, persist: true, schema: Config,
  initial: () => ({ ...defaults }), checkpointWhen: () => true,
});
const Store = tldr.local("settings-store", {
  version: 1, params: {},
  members: { configs: keyed(Config), put: method(obj({ person: PersonId, config: Config })) },
});

export default defineFacet(host => {
  host.serve(Store, (_params, self) => {
    const configs = self.document(Saved);
    return {
      configs,
      put: ({ person, config }, ctx) => self.tx(async tx => {
        Object.assign(await tx.draft(configs, person), config);
        return null;
      }, ctx),
    };
  });
  host.serve(Settings, (_params, principal, _admitted, self) => {
    const { person } = principal as Extract<PiRoamPrincipal, { kind: "person" }>;
    const store = self.get(Store, {});
    return { config: store.configs.at(person), save: (config, ctx) => store.put({ person, config }, ctx) };
  }, { admit: admitOwner });
  host.serve(Selection, ({ person }, _principal, _admitted, self) => ({
    config: self.get(Store, {}).configs.at(person),
  }), {
    admit: (_params, principal) => constant(principal.kind === "worker" ? allow({}) : deny("Session workers only")),
  });
});
