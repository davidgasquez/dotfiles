import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { callerOfPrincipal, givesTo, OneThing, placedFolder } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { VcsBackends } from "@earendil-works/pi-roam/v1/server/vcs";
import { empty, summary } from "./counts.ts";
import { Status } from "./plugin.ts";

const working = { from: "working", to: "working" };
const yes = allow({});
const no = deny("Git status requires access to the project and Use of This device.");

export default defineFacet(host => {
  // All sidebar rows poll independently; share one failure budget across them.
  let nextErrorAt = 0;
  host.serve(Status, ({ workspace }, _principal, _admitted, self) => {
    const connections = self.registry(MachineConnections);
    const backends = self.registry(VcsBackends);
    const device = self.get(OneThing, { kind: ThisDevice.name }).thing;
    return {
      async read(_, ctx) {
        // No client-provided path, no remote connections. Use Roam's hardened
        // Git backend, including its no-filters, no-external-diff policy.
        const choice = (await nearestDefaults(workspace, ctx)).location;
        if (choice?.kind !== "folder" || choice.location.machine !== device.value) return empty;
        const machine = await connections.value.reach(choice.location.machine, ThisDevice.name, ctx);
        if (!machine) return empty;
        const placed = await placedFolder(machine.env, choice.location.folder, ctx);
        if (!placed.ok) return empty;
        const ordered = [...backends.value.values()].map(item => item.value).sort((a, b) => b.priority - a.priority);
        const start = performance.now();
        try {
          for (const backend of ordered) {
            const root = await backend.root(machine.env, placed.value, ctx);
            if (root) return await summary(folder => backend.files(machine.env, root, working, folder, ctx));
          }
          return empty;
        } catch (error) {
          const now = performance.now();
          if (!ctx.abortSignal?.aborted && now >= nextErrorAt) {
            nextErrorAt = now + 60_000;
            process.stderr.write(`david.git-status: task=read_status outcome=error ms=${Math.round(now - start)}\n`);
          }
          throw error;
        }
      },
    };
  }, {
    admit({ workspace }, principal, self) {
      if (principal.kind !== "person") return constant(no);
      const answers = givesTo(self, workspace, callerOfPrincipal(principal));
      const device = self.get(OneThing, { kind: ThisDevice.name }).thing;
      return self.derive([answers, device], ([given, id]) =>
        Object.hasOwn(given, workspace) &&
        id !== "" && given[id]?.ticks.includes("use") ? yes : no);
    },
  });
});
