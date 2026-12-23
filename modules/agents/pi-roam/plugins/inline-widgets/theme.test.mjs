import assert from "node:assert/strict";
import test from "node:test";
import { connectPreview, installTheme } from "./theme.ts";

test("previews share theme updates and request a new address on reload", t => {
  const system = new EventTarget();
  const root = {dataset: {colorScheme: 'light'}};
  const observers = new Set();
  let reads = 0;
  const globals = {
    document: {documentElement: root, head: {}},
    getComputedStyle() { reads++; return {getPropertyValue: () => ''}; },
    matchMedia: () => system,
    MutationObserver: class {
      constructor(update) { this.update = update; }
      observe() { observers.add(this.update); }
      disconnect() { observers.delete(this.update); }
    },
  };
  Object.assign(globalThis, globals);
  t.after(() => { for (const key of Object.keys(globals)) delete globalThis[key]; });

  let reloads = 0;
  function preview() {
    const frame = new EventTarget();
    const messages = [];
    frame.contentWindow = {postMessage: data => messages.push(data)};
    const stop = connectPreview(frame, 'measure()', () => reloads++);
    const load = () => frame.dispatchEvent(new Event('load'));
    load();
    assert.equal(messages[0].code, installTheme + 'measure()');
    assert.equal(messages[1].vars['--pi-scheme'], 'light');
    return {messages, load, stop};
  }
  const a = preview(), b = preview();
  assert.equal(observers.size, 1);
  const before = reads;
  observers.forEach(update => update()); // unrelated root change
  assert.equal(reads, before + 1);
  assert.equal(a.messages.length, 2);
  assert.equal(b.messages.length, 2);
  root.dataset.colorScheme = 'dark';
  observers.forEach(update => update());
  for (const frame of [a, b]) {
    assert.equal(frame.messages.length, 3);
    assert.equal(frame.messages[2].vars['--pi-scheme'], 'dark');
  }
  assert.equal(reloads, 0);
  a.load();
  assert.equal(reloads, 1);
  assert.equal(a.messages.length, 3, 'no reinjection into an exhausted address');
  a.stop();
  assert.equal(observers.size, 1);
  b.stop();
  assert.equal(observers.size, 0);
  system.dispatchEvent(new Event('change'));
  assert.equal(reads, before + 2, 'last preview releases the media listener');
});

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
