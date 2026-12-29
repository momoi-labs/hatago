import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "vite";
import { applyConsoleWidth, chooseConsoleWidth, consoleWidths, currentConsoleWidth, isConsoleWidth } from "../src/lib/viewportWidth.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = await mkdtemp(join(root, ".viewport-width-test-"));
after(() => rm(outDir, { recursive: true, force: true }));
await build({
  root,
  configFile: false,
  logLevel: "silent",
  build: {
    ssr: join(root, "src/lib/settingsSections.ts"),
    outDir,
    rollupOptions: { output: { entryFileNames: "settingsSections.mjs" } },
  },
});
const { settingMatches, settingsPath, settingsSections } = await import(pathToFileURL(join(outDir, "settingsSections.mjs")));

const key = "hatago-console-width";
const samples = [
  [null, "auto"], ["invalid", "auto"], ["auto", "auto"],
  ["50", "50"], ["75", "75"], ["100", "100"], ["blocked", "auto"],
];

function storage(stored) {
  const values = new Map(stored === null ? [] : [[key, stored]]);
  const guard = () => { if (stored === "blocked") throw new Error("Storage unavailable"); };
  return {
    getItem(name) { guard(); return values.get(name) ?? null; },
    setItem(name, value) { guard(); values.set(name, value); },
  };
}

function install(stored) {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage(stored) });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { dataset: {} } } });
}

beforeEach(() => install(null));

test("reads the saved width and falls back to auto", () => {
  for (const [stored, expected] of samples) {
    install(stored);
    assert.equal(currentConsoleWidth(), expected, String(stored));
  }
});

test("choosing a width applies and saves it", () => {
  for (const width of consoleWidths) {
    chooseConsoleWidth(width);
    assert.equal(document.documentElement.dataset.consoleWidth, width);
    assert.equal(localStorage.getItem(key), width);
  }
});

test("a width that cannot be saved still applies to this page", () => {
  install("blocked");
  chooseConsoleWidth("75");
  assert.equal(document.documentElement.dataset.consoleWidth, "75");
  assert.equal(currentConsoleWidth(), "75");
});

test("applying a width leaves storage alone", () => {
  applyConsoleWidth("50");
  assert.equal(document.documentElement.dataset.consoleWidth, "50");
  assert.equal(localStorage.getItem(key), null);
});

test("only the four widths are valid", () => {
  for (const width of consoleWidths) assert.ok(isConsoleWidth(width));
  for (const other of ["25", "", null, undefined, 50]) assert.ok(!isConsoleWidth(other));
});

test("the console restores the width before first paint", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(html.indexOf(script) < html.indexOf("<body>"));
  for (const [stored, expected] of samples) {
    const document = { documentElement: { dataset: {} }, querySelector: () => null };
    runInNewContext(script, { document, localStorage: storage(stored) });
    assert.equal(document.documentElement.dataset.consoleWidth, expected, String(stored));
  }
});

test("Display is the first General setting and search finds it", () => {
  const general = settingsSections[0];
  const display = general.settings[0];
  assert.equal(display.id, "display");
  for (const term of ["Display", "width", "layout", "viewport", "centered", "full screen", "console"]) {
    assert.ok(settingMatches(general.title, display, term), term);
  }
  assert.deepEqual(settingsPath("general/display"), { section: "general", setting: "display" });
});
