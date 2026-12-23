import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { allow, constant, type Ctx, defineFacet, deny, forbidden, invalid, PI_WORKSPACE, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { RolePersons } from "@earendil-works/pi-roam/v1/server";
import { agentsHoldWork } from "@earendil-works/pi-roam/v1/server/control";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { servePairing, Store } from "./vault.ts";
import { Channel } from "./channel.ts";
import { groupName } from "./group.ts";
import { Chrome, type Results } from "./own.ts";
import { browser, ChromeTools, tools } from "./plugin.ts";

const switches = browser.thingValue(ChromeTools, "switches", switchesValue(tools));

export default defineFacet(host => {
  servePairing(host);
  serveToolSwitches(host, ChromeTools, tools, switches);
  host.serve(Chrome, (_params, _principal, { session }, self) => {
    const people = self.get(RolePersons, { workspace: PI_WORKSPACE }).persons;
    const channel = new Channel(pluginFile("driver/main.mjs"));
    self.open(async () => channel, async c => { await c.close(); });
    self.on(people, ({ value }) => { if (value.length !== 1) channel.close(); });
    async function checkAccess(ctx: Ctx<PiRoamPrincipal>) {
      if (!await agentsHoldWork(session, ctx) || people.value.length !== 1) {
        channel.close();
        throw forbidden("Chrome requires a single-user Pi and Work on This device.");
      }
    }
    async function run<K extends Exclude<keyof Results, "connect">>(op: K, args: object, ctx: Ctx<PiRoamPrincipal>) {
      await checkAccess(ctx);
      return channel.call(op, args, ctx);
    }
    const current = self.get(Store, {}).current;
    const secrets = self.get(Secrets, {});
    self.on(current, () => { channel.close(); });
    async function connect(ctx: Ctx<PiRoamPrincipal>) {
      await checkAccess(ctx);
      const args = {
        group: groupName(session),
        profile: "Default",
        userDataDir: join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "google-chrome"),
        chrome: join("/etc/profiles/per-user", userInfo().username, "bin/google-chrome-stable"),
      };
      const binding = current.value;
      if (!binding) throw forbidden("Chrome is not paired. Save a Playwright Extension token in Pi’s Chrome settings first.");
      if (channel.connected) return channel.call("connect", {}, ctx);
      try {
        return await withSecret(secrets, binding, bytes => {
          if (people.value.length !== 1 || current.value?.token !== binding.token) throw forbidden("Pairing changed. Connect again.");
          return channel.call("connect", { ...args, pairing: new TextDecoder().decode(bytes) }, ctx);
        }, ctx);
      } catch (error) {
        if (valueUnavailable(error)) throw forbidden("Saved Chrome token unavailable. Replace or remove it in Pi’s Chrome settings.");
        throw error;
      }
    }
    return {
      connect: (_, ctx) => connect(ctx),
      inspect: (args, ctx) => run("inspect", args, ctx),
      act: (args, ctx) => run("act", args, ctx),
      screenshot: (args, ctx) => run("screenshot", args, ctx),
      disconnect: async () => {
        if (!await channel.close()) throw invalid("args", "Chrome disconnected, but some Pi tabs may still be open.");
        return {};
      },
    };
  }, {
    untraced: true,
    admit: (_, principal) => constant(principal.kind === "worker"
      ? allow({ session: principal.session }) : deny("Chrome requires a session worker.")),
  });
});
