import test from "node:test";
import assert from "node:assert/strict";

test("Web entry registers in rightSidebar instead of left sidebar panels when available", async () => {
  const web = await import(new URL("../dist/web/index.mjs", import.meta.url).href);
  const ctrl = new AbortController();
  let leftRegistered = 0;
  let rightRegistered = 0;
  let registeredTab: any;
  const storageListeners = new Set<(s: Record<string, unknown>) => void>();

  const dispose = await web.activate({
    signal: ctrl.signal,
    backend: { invoke: async () => ({}) },
    storage: {
      get: async () => ({}),
      onChange: (fn: (s: Record<string, unknown>) => void) => {
        storageListeners.add(fn);
        return () => storageListeners.delete(fn);
      },
    },
    assets: {
      url: (p: string) => `/api/extensions/assets/the-museion/a/b/${p}`,
    },
    track() {},
    panels: {
      register: () => {
        leftRegistered++;
        return () => leftRegistered--;
      },
    },
    rightSidebar: {
      registerTab: (tab: any) => {
        registeredTab = tab;
        rightRegistered++;
        return () => rightRegistered--;
      },
      openTab: () => true,
      toggleTab: () => true,
    },
  });

  assert.equal(leftRegistered, 0);
  assert.equal(rightRegistered, 1);
  assert.equal(registeredTab.id, "the-museion");
  assert.equal(registeredTab.title["zh-CN"], "缪斯殿");
  assert.equal(registeredTab.showInGuide, true);
  assert.equal(registeredTab.pinInStrip, true);
  assert.equal(
    registeredTab.icon,
    "/api/extensions/assets/the-museion/a/b/assets/icon.png",
  );

  dispose();
  assert.equal(rightRegistered, 0);
  assert.equal(storageListeners.size, 0);
});

test("Web entry never adds a left-sidebar panel even on hosts without rightSidebar", async () => {
  const web = await import(new URL("../dist/web/index.mjs", import.meta.url).href);
  const ctrl = new AbortController();
  let leftRegistered = 0;

  const dispose = await web.activate({
    signal: ctrl.signal,
    backend: { invoke: async () => ({}) },
    storage: {
      get: async () => ({}),
      onChange: () => () => {},
    },
    assets: { url: (p: string) => p },
    track() {},
    panels: {
      register: () => {
        leftRegistered++;
        return () => leftRegistered--;
      },
    },
  });

  assert.equal(leftRegistered, 0);

  dispose();
  assert.equal(leftRegistered, 0);
});
