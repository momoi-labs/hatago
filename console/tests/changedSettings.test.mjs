import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";
import { chooseConsoleWidth } from "../src/lib/viewportWidth.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = await mkdtemp(join(root, ".changed-settings-test-"));
after(() => rm(outDir, { recursive: true, force: true }));
await build({
  root,
  configFile: false,
  logLevel: "silent",
  esbuild: { jsx: "automatic" },
  build: {
    ssr: join(root, "src/views/Settings.tsx"),
    outDir,
    rollupOptions: { output: { entryFileNames: "Settings.mjs" } },
  },
});
const { useChangedSettings } = await import(pathToFileURL(join(outDir, "Settings.mjs")));

function changedCount() {
  let changed;
  function Probe() {
    ({ changed } = useChangedSettings(false));
    return null;
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe)));
  return changed.size;
}

test("a fixed console width counts as one changed setting", (t) => {
  const values = new Map();
  const globals = {
    localStorage: { getItem: (name) => values.get(name) ?? null, setItem: (name, value) => values.set(name, value) },
    document: { documentElement: { dataset: {} } },
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }

  assert.equal(changedCount(), 0);
  for (const width of ["50", "75", "100"]) {
    chooseConsoleWidth(width);
    assert.equal(changedCount(), 1, width);
    chooseConsoleWidth("auto");
    assert.equal(changedCount(), 0, `auto after ${width}`);
  }
});
