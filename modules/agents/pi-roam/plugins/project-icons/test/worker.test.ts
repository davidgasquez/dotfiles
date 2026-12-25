import assert from "node:assert/strict";
import { rm, truncate, writeFile } from "node:fs/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type FolderPath, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { builtInPlugin, owner, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { MAX_BYTES, PNG } from "../icons.ts";
import { Icons } from "../plugin.ts";

it("agents need Rename on the project; thumbnails survive source removal and never replace personal choices", async () => {
  const plugin = import.meta.dirname + "/..";
  const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const me = await owner(server, ctx);
    const client = await server.client(me, ctx);
    const folder = server.home as FolderPath;
    const { workspace, machine } = await server.host.root(async root => {
      const things = await root.get(Things, {});
      const machine = (await root.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
      const project = await makeWorkspace(things, Project, {
        workspace: await things.pi({}, root), by: { kind: "person", person: me.person },
        name: "Music", input: { folder, machine },
      }, root);
      return { workspace: project.workspace, machine };
    }, ctx);
    const harness = await testHarness(server, { plugins: [builtInPlugin("environments"), plugin], location: { machine, folder } }, ctx);
    try {
      const party = { kind: "agent", session: harness.session } as const;
      const grant = (role: "viewer" | "editor") => client.root(async user =>
        (await user.get(Workspace, { workspace })).setRole!({ party, role }, user), ctx);
      async function set(icon: string | null, target = workspace) {
        const code = `return await tools.david__project_icons__set(${JSON.stringify({ workspace: target, icon })})`;
        harness.respond([fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
          fauxAssistantMessage([fauxText("Done")])]);
        await harness.ask("Update icon", ctx);
        return harness.results().at(-1)!.text;
      }
      await grant("viewer");
      assert.match(await set("🎹"), /Rename/);
      await grant("editor");
      assert.match(await set("🎹", harness.workspace), /Rename/);
      assert.match(await set("🎹"), /symbol/);
      const read = () => client.root(async user => {
        const icons = await user.get(Icons, { workspace });
        const saved = await icons.shared.watch(user);
        const personal = await icons.choice.watch(user);
        const result = { shared: saved.value.icon, personal: personal.value.icon };
        await saved.stop();
        await personal.stop();
        return result;
      }, ctx);
      assert.deepEqual(await read(), { shared: "🎹", personal: null });
      await client.root(async user => (await user.get(Icons, { workspace })).save({ icon: "🌙" }, user), ctx);
      await writeFile(folder + "/music.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><circle cx="64" cy="64" r="60"/></svg>');
      assert.match(await set("music.svg"), /image/);
      await rm(folder + "/music.svg");
      const data = (await read()).shared!;
      assert.ok(data.startsWith(PNG));
      const bytes = Buffer.from(data.slice(PNG.length), "base64");
      assert.equal(bytes.readUInt32BE(16), 64);
      await writeFile(folder + "/music.png", bytes);
      assert.match(await set(folder + "/music.png"), /image/);
      const saved = await read();
      assert.ok(saved.shared?.startsWith(PNG));
      assert.equal(saved.personal, "🌙");
      await truncate(folder + "/music.png", MAX_BYTES + 1);
      assert.match(await set("music.png"), /2 MiB/);
      assert.match(await set("https://example.org/music.png"), /local SVG/);
      assert.deepEqual(await read(), saved);
      assert.match(await set(null), /automatic/);
      assert.deepEqual(await read(), { shared: null, personal: "🌙" });
      await grant("viewer");
      assert.match(await set("🎹"), /Rename/);
    } finally { await harness.close(ctx); }
  } finally { await server.close(ctx); }
});
