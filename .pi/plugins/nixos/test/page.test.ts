import assert from "node:assert/strict";
import { copyFile, mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal, until } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import {
  BROWSER_SKIP,
  callAnswer,
  DESKTOP,
  ids,
  openPage,
  owner,
  PHONE,
  TEST_MODEL_PROVIDER,
  testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";

it(
  "installs in exactly one project, reads real counters and opens a private scripted session",
  {
    skip: BROWSER_SKIP,
    timeout: 90000,
  },
  async () => {
    const context = withAbortSignal(AbortSignal.timeout(80000), BACKGROUND_CONTEXT);
    const page = await openPage(
      { plugins: [TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP, colorScheme: "dark" },
      context,
    );
    const { server, browser, as: by } = page;
    try {
      const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
      const provider = await testModelProvider(
        server,
        {
          workspace: pi,
          by,
          script: [
            callAnswer("codemode", {
              code: 'return await tools.david__nixos__dashboard__suggest({ title:"Check timer", evidence:"Test finding", benefit:"Coverage", priority:"low", risk:"low", action:"health" })',
            }),
            "Inspection complete.",
          ],
        },
        context,
      );
      const project = (name: string) =>
        server.host.root(async (ctx) => {
          const things = await ctx.get(Things, {});
          return (
            await makeWorkspace(
              things,
              Project,
              {
                workspace: pi,
                name,
                by: { kind: "person", person: by.person },
                input: { folder: "/etc/nixos", model: { provider, model: ids.model("faux-1"), thinking: "off" } },
              },
              ctx,
            )
          ).workspace;
        }, context);
      const id = await project("NixOS");
      const other = await project("Other");
      const path = join(server.dataDir, "nixos");
      await mkdir(path, { recursive: true });
      const src = join(import.meta.dirname, "..");
      for (const name of await readdir(src)) {
        if (name !== "plugin.json" && /\.(?:json|tsx?|css|md)$/.test(name))
          await copyFile(join(src, name), join(path, name));
      }
      await writeFile(join(path, "scope.ts"), 'export const PROJECT = "' + id + '";');
      // Wrap only the isolated test server’s sampler. Keep real counters,
      // but control the alert so the check doesn't depend on Helix's health.
      await rename(join(path, "samples.ts"), join(path, "real-samples.ts"));
      await writeFile(
        join(path, "samples.ts"),
        `
        import { existsSync } from "node:fs";
        import { sampler as real } from "./real-samples.ts";
        export function sampler() {
          const sample = real();
          return async (refresh) => {
            const {metrics,stats} = await sample(refresh);
            const alerts = existsSync(${JSON.stringify(join(server.dataDir, "recovered"))}) ? [] :
              [{key:"upgrade",title:"Test upgrade failure",evidence:"Scripted alert"}];
            return {metrics:metrics && {...metrics,alerts:[]},stats:stats && {...stats,alerts}};
          };
        }
      `,
      );
      await copyFile(join(src, "plugin.json"), join(path, "plugin.json"));
      await rename(path, join(server.userRoot, "nixos"));
      await until(server.plugins, (marks) => marks.set || marks.dirty.length > 0, context);
      const applied = await server.apply(context);
      assert.equal(applied.record.stopped, null);
      const wait = (exp: string) =>
        Promise.race([
          browser.wait(exp),
          new Promise<never>((_, r) => setTimeout(() => r(new Error(exp)), 10000).unref()),
        ]);
      await page.open("/?app=pi.coding.app");
      for (const workspace of [id, other]) {
        await wait(`document.querySelector('[data-coding-fold="${workspace}"]')`);
        const fold = `[data-coding-fold="${workspace}"]`;
        if (
          !(await browser.evaluate(
            `document.querySelector('${fold}').closest('[data-coding-item]').querySelector('[aria-expanded=true]') !== null`,
          ))
        )
          await browser.click(fold);
      }
      const dashboard = `[...document.querySelectorAll('[data-coding-thing]')].find(el=>el.textContent.includes('NixOS Control Center'))`;
      await wait(dashboard);
      assert.equal(
        await browser.evaluate(
          `[...document.querySelectorAll("[data-coding-thing]")].filter(el=>el.textContent.includes("NixOS Control Center")).length`,
        ),
        1,
      );
      await browser.evaluate(`${dashboard}.click()`);
      await wait("document.body.innerText.includes('System health')");
      await wait("document.querySelector('[data-view=memory]')");
      const panel = "[data-nixos-dashboard]";
      const nav = async (label: string) => {
        await browser.evaluate(
          `[...document.querySelectorAll("${panel} nav button")].find(b=>b.textContent.includes("${label}")).click()`,
        );
        await wait(`document.querySelector("${panel} nav [aria-current]")?.textContent.includes("${label}")`);
      };
      await browser.click("[data-view=memory]");
      await wait("document.querySelector('[data-view=memory][aria-pressed=true]')");
      await wait("document.body.innerText.includes('Next run')");
      await wait("document.body.innerText.includes('Test upgrade failure')");
      await wait("document.querySelector('[data-nixos-badge]')?.getAttribute('aria-label')==='1 active alert'");
      await writeFile(join(server.dataDir, "recovered"), "");
      await wait(
        "!document.querySelector('[data-nixos-badge]') && !document.querySelector('[aria-label=\"Monitor alerts\"]')",
      );
      await wait("document.querySelector('[data-view=memory][aria-pressed=true]')");
      await browser.click('[aria-label="Refresh system data"]');
      await wait("!document.body.innerText.includes('Refreshing…')");
      if (process.env.NIXOS_SHOT) await browser.screenshot(process.env.NIXOS_SHOT);
      await browser.size(PHONE);
      await wait("document.querySelector('[data-view=memory]')");
      if (process.env.NIXOS_SHOT) await browser.screenshot(process.env.NIXOS_SHOT + ".phone.png");
      await nav("Fleet");
      await wait("document.body.innerText.includes('Check tau')");
      await browser.size(DESKTOP);
      await nav("Agents");
      if (process.env.NIXOS_SHOT) await browser.screenshot(process.env.NIXOS_SHOT + ".agents.png");
      await browser.evaluate(
        `[...document.querySelectorAll('button')].find(el=>el.innerText.includes("Health check")).click()`,
      );
      await wait("document.body.innerText.includes('Inspection complete.')");
      await browser.evaluate(`${dashboard}.click()`);
      await wait("document.querySelector('[data-nixos-dashboard] nav')");
      await nav("Inbox");
      await wait("document.querySelector('[data-nixos-dashboard]')?.innerText.includes('Check timer')");
      await wait("document.querySelector('[data-nixos-badge]')?.getAttribute('aria-label')==='1 new suggestion'");
      if (process.env.NIXOS_SHOT) await browser.screenshot(process.env.NIXOS_SHOT + ".inbox.png");
      await browser.evaluate(`[...document.querySelectorAll("button")].find(el=>el.innerText==="Snooze 24h").click()`);
      await wait("document.body.innerText.includes('No open suggestions.')");
      await wait("!document.querySelector('[data-nixos-badge]')");
      assert.deepEqual(server.errors, []);
      assert.deepEqual(server.pageErrors, []);
    } catch (error) {
      console.error(
        await browser.evaluate("document.body.innerText.slice(0,2000)"),
        server.errors.slice(0, 2),
        server.pageErrors,
      );
      throw error;
    } finally {
      await page.close(BACKGROUND_CONTEXT);
    }
  },
);
