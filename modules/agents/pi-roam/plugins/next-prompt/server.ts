import {
  allow, constant, defineFacet, deny, keyed, method, obj, PersonId, type PiRoamPrincipal, type SessionId,
} from "@earendil-works/pi-roam/v1";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { Latest, type Ready } from "./cache.ts";
import { Config, defaults, Selection, Settings } from "./config.ts";
import { next } from "./plugin.ts";

// One small persisted document per person, not a chat setting or a browser preference.
const Saved = next.document("saved", {
  version: 1, keyed: true, persist: true, schema: Config,
  initial: () => ({ ...defaults }), checkpointWhen: () => true,
});
const Store = next.local("settings-store", {
  version: 1, params: {},
  members: { configs: keyed(Config), put: method(obj({ person: PersonId, config: Config })) },
});

export default defineFacet((host, facet) => {
  // Volatile, bounded, and indexed only by the authenticated worker's own session.
  const latest = new Map<SessionId, Ready>();
  facet.contribute(SessionRemoved, async session => { latest.delete(session); });
  host.serve(Latest, (_params, _principal, { session }) => ({
    read: async () => latest.get(session) ?? null,
    put: async item => {
      latest.delete(session);
      if (latest.size >= 256) latest.delete(latest.keys().next().value!);
      latest.set(session, item);
      return null;
    },
    forget: async ({ turn }) => {
      if (latest.get(session)?.turn === turn) latest.delete(session);
      return null;
    },
  }), {
    admit: (_params, principal) => constant(principal.kind === "worker"
      ? allow({ session: principal.session }) : deny("Session workers only")),
  });

  host.serve(Store, (_params, self) => {
    const configs = self.document(Saved);
    return {
      configs,
      put: ({ person, config }, ctx) => self.tx(async tx => {
        const draft = await tx.draft(configs, person);
        draft.target = config.target;
        draft.thinking = config.thinking;
        return null;
      }, ctx),
    };
  });

  host.serve(Settings, (_params, principal, _admitted, self) => {
    const { person } = principal as Extract<PiRoamPrincipal, { kind: "person" }>;
    const store = self.get(Store, {});
    const config = store.configs.at(person);
    return { config, save: (value, ctx) => store.put({ person, config: value }, ctx) };
  }, {
    admit: (_params, principal) => constant(principal.kind === "person" ? allow({}) : deny("Sign in first")),
  });

  host.serve(Selection, ({ person }, _principal, _admitted, self) => {
    const config = self.get(Store, {}).configs.at(person);
    return { config };
  }, {
    admit: (_params, principal) => constant(principal.kind === "worker" ? allow({}) : deny("Session workers only")),
  });
});
