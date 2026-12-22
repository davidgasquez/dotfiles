import assert from "node:assert/strict";
import test from "node:test";
import { installTheme } from "./theme.ts";

test("the frame only accepts theme data from its parent and refreshes in place", () => {
  const values = new Map(), events = [];
  const parent = {};
  const root = { style: {
    setProperty: (k,v) => values.set(k,v),
    removeProperty: k => values.delete(k),
  }};
  let receive;
  const init = new Function("document", "parent", "window", "addEventListener", installTheme);
  init({documentElement:root, createElement:()=>({}), head:{prepend(){}}}, parent,
    {dispatchEvent:e=>events.push(e.type)}, (name, listener) => {if(name === "message") receive = listener});
  const data = {channel:"david.inline-widgets.theme", vars:{"--pi-bg":"#303446","--pi-accent":"#ca9ee6"}};
  receive({source:{}, data});
  receive({source:parent, data:{...data, channel:"other"}});
  assert.equal(values.size, 0);
  receive({source:parent, data});
  assert.equal(values.get("--pi-accent"), "#ca9ee6");
  receive({source:parent, data:{...data,vars:{"--pi-bg":"white"}}});
  assert.equal(values.get("--pi-bg"), "white");
  assert.equal(values.has("--pi-accent"), false);
  assert.deepEqual(events, ["pi-theme","pi-theme"]);
});
