import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Card } from "@momoi-labs/kiso-react";
import { applyTheme, currentTheme } from "../src/lib/theme.ts";

const appearance = {
  lang: "en",
  "data-theme": "light",
  "data-accent": "noren",
  "data-neutral": "snes",
  "data-primary": "accent",
  "data-typeface": "inter",
  "data-technical-text": "mono",
  "data-control-style": "flat",
  "data-progress-style": "segmented",
  "data-panel-labels": "none",
  "data-chart-palette": "mono",
  "data-chart-line": "straight",
  "data-chart-fill": "none",
  "data-border-style": "solid",
  "data-shadow-style": "none",
  "data-corner-style": "rounded",
  "data-corner-marks": "none",
  "data-corner-size": "medium",
  "data-mark-size": "medium",
  "data-visual-style": "aresta",
  "data-outer-shadow-style": "inherit",
  "data-outer-border-style": "solid",
  "data-outer-corner-style": "inherit",
  "data-outer-corner-marks": "inherit",
  "data-frame-scope": "all",
  "data-mark-scope": "panels",
  "data-shadow-scope": "first",
  "data-mark-clearance": "normal",
  "data-background-style": "ajiro",
  "data-background-strength": "visible",
  "data-background-placement": "outside",
  "data-diagram-background-style": "inherit",
  "data-diagram-background-strength": "inherit",
  "data-frame-detail": "medium",
  "data-paper-tone": "theme",
  "data-chrome-tone": "surface",
  "data-panel-fill": "solid",
  "data-brand-stripe": "none",
  "data-chart-layout": "standard",
  "data-chart-legend": "table",
  "data-app-shell": "default",
  "data-app-shell-outer": "auto",
  "data-shell-bottom": "default",
  "data-shell-bottom-style": "none",
  "data-shell-right": "default",
  "data-brand-bar": "separate",
  "data-header-variant": "default",
  "data-header-size": "default",
  "data-page-width": "full",
  "data-page-align": "start",
};

for (const entry of ["index", "login", "setup"]) {
  const html = readFileSync(new URL(`../${entry}.html`, import.meta.url), "utf8");
  test(`${entry} uses the product appearance`, () => {
    const attributes = Object.fromEntries(
      [...html.match(/<html\b[^>]*>/)[0].matchAll(/([\w-]+)="([^"]*)"/g)]
        .map(([, name, value]) => [name, value]),
    );
    const headerVariant = entry === "index" ? "default" : "floating";
    assert.deepEqual(attributes, { ...appearance, "data-header-variant": headerVariant });
    assert.equal(attributes["data-shadow-scope"], "first");
    for (const dead of ["data-header-width", "data-landing-bands"]) assert.ok(!(dead in attributes), dead);
  });

  test(`${entry} loads only the configured fonts and declares theme-color`, () => {
    assert.doesNotMatch(html, /DM\+Sans/);
    assert.match(html, /<meta name="theme-color" content="#e8e5db">/);
  });

  test(`${entry} applies the saved theme before first paint`, () => {
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    for (const stored of [null, "invalid", "light", "dark", "system", "blocked"]) {
      let themeColor = "#e8e5db";
      const document = {
        documentElement: { dataset: { theme: "light" } },
        querySelector(selector) {
          return selector === 'meta[name="theme-color"]'
            ? { setAttribute(_name, value) { themeColor = value; } }
            : null;
        },
      };
      runInNewContext(script, {
        document,
        matchMedia: () => ({ matches: false }),
        localStorage: { getItem() {
          if (stored === "blocked") throw new Error("Storage unavailable");
          return stored;
        } },
      });
      const expected = stored === "system" ? undefined : stored === "dark" ? "dark" : "light";
      assert.equal(document.documentElement.dataset.theme, expected, stored);
      assert.equal(themeColor, stored === "dark" ? "#292824" : "#e8e5db", stored);
    }
  });
}

test("theme selection agrees with the first-paint default and keeps system support", (t) => {
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  t.after(() => {
    for (const [name, descriptor] of [["localStorage", storageDescriptor], ["document", documentDescriptor]]) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true, value: { documentElement: { dataset: {} } },
  });
  for (const stored of [null, "invalid", "light", "dark", "system", "blocked"]) {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true, value: { getItem() {
        if (stored === "blocked") throw new Error("Storage unavailable");
        return stored;
      } },
    });
    const expected = ["light", "dark", "system"].includes(stored) ? stored : "light";
    assert.equal(currentTheme(), expected);
    applyTheme(currentTheme());
    assert.equal(document.documentElement.dataset.theme, expected === "system" ? undefined : expected);
  }
});

test("login inherits the product background instead of overriding it", () => {
  const loginSource = readFileSync(new URL("../src/login.tsx", import.meta.url), "utf8");
  const wizardSource = readFileSync(new URL("../src/components/OnboardingWizard.tsx", import.meta.url), "utf8");
  const main = wizardSource.match(/<main\b[^>]*>/)[0];
  assert.doesNotMatch(loginSource, /data-background-/);
  assert.doesNotMatch(main, /data-background-/);
});

test("Kiso cards include the shaped shadow paint layer", () => {
  const markup = renderToStaticMarkup(createElement(Card, null, "Panel content"));
  assert.match(markup, /<span class="panel-shadow" aria-hidden="true"><span><span><\/span><\/span><span><\/span><\/span>/);
  assert.match(markup, /Panel content/);
});

test("the console and wizard backdrops paint the Kiso canvas", () => {
  const css = readFileSync(new URL("../src/console.css", import.meta.url), "utf8");
  const [, backdrop] = css.match(/body:has\(> #root > \.app-shell\)::before,\s*\.wizard-shell::before \{([^}]*)\}/);
  for (const name of ["mask", "mask-color", "size", "repeat", "position", "opacity"]) {
    assert.ok(backdrop.includes(`var(--canvas-${name})`), name);
  }
  assert.match(backdrop, /pointer-events: none/);
  const [, wizard] = css.match(/\n\.wizard-shell \{([^}]*)\}/);
  assert.doesNotMatch(wizard, /background-image/);
  assert.doesNotMatch(css, /data:image|repeating-linear-gradient/);
});

test("muted text keeps its tone on the solid console frame", () => {
  const css = readFileSync(new URL("../src/console.css", import.meta.url), "utf8");
  const [, main] = css.match(/#root > \.app-shell > main \{([^}]*)\}/);
  for (const name of ["muted", "subtle"]) {
    assert.ok(main.includes(`--color-${name}-foreground: inherit`), name);
  }
});

test("the gutter pattern goes away when the console has no gutters", () => {
  const css = readFileSync(new URL("../src/console.css", import.meta.url), "utf8");
  const hidden = String.raw`body:has\(> #root > \.app-shell\)::before[^{}]*\{ display: none; \}`;
  assert.match(css, new RegExp(String.raw`\[data-console-width="100"\] ${hidden}`));
  for (const query of ["(max-width: 1380px)", "print, (forced-colors: active)"]) {
    assert.match(css, new RegExp(String.raw`@media ${query.replace(/[()]/g, "\\$&")} \{\s*(?:[^{}]*\{[^{}]*\}\s*)*?${hidden}`), query);
  }
});
