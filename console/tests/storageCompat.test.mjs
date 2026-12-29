import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";
import { readStored, writeStored } from "../src/lib/storageCompat.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = await mkdtemp(join(root, ".storage-compat-test-"));
after(() => rm(outDir, { recursive: true, force: true }));
await build({
  root, configFile: false, logLevel: "silent",
  build: {
    ssr: join(root, "src/lib/useStoredLayout.ts"), outDir,
    rollupOptions: { output: { entryFileNames: "useStoredLayout.mjs" } },
  },
});
const { useStoredLayout } = await import(pathToFileURL(join(outDir, "useStoredLayout.mjs")));

function install(entries = {}, blocked = []) {
  const values = new Map(Object.entries(entries));
  const guard = (name) => { if (blocked.includes(name) || blocked === "all") throw new Error("Storage unavailable"); };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem(name) { guard(name); return values.get(name) ?? null; },
      setItem(name, value) { guard(name); values.set(name, value); },
    },
  });
  return values;
}

const view = () => readStored("apps-view", (raw) => raw === "table" || raw === "cards" ? raw : undefined);

function storedLayout(key) {
  let result;
  renderToStaticMarkup(createElement(() => { result = useStoredLayout(key); return null; }));
  return result;
}

test("the hatago key wins and the self-host key fills in when it is absent", () => {
  install({ "hatago:apps-view": "cards", "self-host:apps-view": "table" });
  assert.equal(view(), "cards");
  install({ "self-host:apps-view": "table" });
  assert.equal(view(), "table");
  install();
  assert.equal(view(), undefined);
});

test("an unreadable or invalid hatago value falls back to the self-host key", () => {
  install({ "hatago:apps-view": "grid", "self-host:apps-view": "table" });
  assert.equal(view(), "table");
  install({ "self-host:apps-view": "table" }, ["hatago:apps-view"]);
  assert.equal(view(), "table");
});

test("a write touches only the hatago key", () => {
  const values = install({ "self-host:apps-view": "table" });
  writeStored("apps-view", "cards");
  assert.deepEqual(Object.fromEntries(values), { "self-host:apps-view": "table", "hatago:apps-view": "cards" });
  assert.equal(view(), "cards");
});

test("blocked storage never throws", () => {
  install({ "hatago:apps-view": "table" }, "all");
  assert.equal(view(), undefined);
  assert.doesNotThrow(() => writeStored("apps-view", "table"));
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("Denied"); } });
  assert.equal(view(), undefined);
  assert.doesNotThrow(() => writeStored("apps-view", "table"));
});

test("a saved layout is read from either key and malformed JSON is skipped", () => {
  const current = { rows: [["a", "b"]], sizes: { a: 1 } };
  const legacy = { rows: [["b"], ["a"]], sizes: {} };
  const saved = JSON.stringify(legacy);
  install({ "hatago:layout:summary:native": JSON.stringify(current), "self-host:layout:summary:native": saved });
  assert.deepEqual(storedLayout("summary:native")[0], current);
  for (const malformed of ["{", "null", "7", "{}", '{"rows":[]}']) {
    install({ "hatago:layout:summary:native": malformed, "self-host:layout:summary:native": saved });
    assert.deepEqual(storedLayout("summary:native")[0], legacy, malformed);
    install({ "self-host:layout:summary:native": malformed });
    assert.equal(storedLayout("summary:native")[0], undefined, malformed);
  }
});

test("saving a layout writes only the hatago key", () => {
  const values = install();
  const layout = { rows: [["a"]], sizes: {} };
  storedLayout("summary:database")[1](layout);
  assert.deepEqual([...values], [["hatago:layout:summary:database", JSON.stringify(layout)]]);
});
