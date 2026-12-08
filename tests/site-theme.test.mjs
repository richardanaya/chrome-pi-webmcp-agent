import test from "node:test";
import assert from "node:assert/strict";
import {
  contrastRatio,
  deriveAdaptiveThemePalette,
  parseCssColor,
} from "../extension/src/site-theme.js";
import { discoverWebMcpToolsInPage } from "../extension/src/webmcp-page.js";

test("parseCssColor parses hex, rgb, hsl, named colors and rejects invalid/injection strings", () => {
  assert.deepEqual(parseCssColor("#fff"), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseCssColor("#0d1117"), { r: 13, g: 17, b: 23, a: 1 });
  assert.deepEqual(parseCssColor("rgb(10, 20, 30)"), { r: 10, g: 20, b: 30, a: 1 });
  assert.deepEqual(parseCssColor("rgb(10 20 30 / 50%)"), { r: 10, g: 20, b: 30, a: 0.5 });
  assert.deepEqual(parseCssColor("hsl(240, 100%, 50%)"), { r: 0, g: 0, b: 255, a: 1 });
  assert.deepEqual(parseCssColor("midnightblue"), { r: 25, g: 25, b: 112, a: 1 });

  assert.equal(parseCssColor("transparent"), null);
  assert.equal(parseCssColor("red; background: url(javascript:alert(1))"), null);
  assert.equal(parseCssColor("expression(alert(1))"), null);
  assert.equal(parseCssColor(""), null);
});

test("deriveAdaptiveThemePalette maintains WCAG AA (>= 4.5:1) contrast across arbitrary theme-color values", () => {
  const samples = [
    "#000000",
    "#0d1117",
    "#1e293b",
    "#0969da",
    "#635bff",
    "#1db954",
    "#facc15",
    "#ff4500",
    "#f6f8fa",
    "#ffffff",
    "#fef3c7",
    "hsl(265 65% 28%)",
    "rgb(244 244 245)",
  ];

  for (const sample of samples) {
    const palette = deriveAdaptiveThemePalette({ themeColor: sample });
    assert.ok(palette, `Expected palette for ${sample}`);
    const baseRgb = parseCssColor(palette.vars["--bg-base"]);
    const strongTextRgb = parseCssColor(palette.vars["--text-strong"]);
    assert.ok(baseRgb && strongTextRgb);
    const ratio = contrastRatio(baseRgb, strongTextRgb);
    assert.ok(
      ratio >= 4.5,
      `Expected contrast >= 4.5 for ${sample} (${palette.mode}), got ${ratio.toFixed(2)}`
    );
  }
});

test("deriveAdaptiveThemePalette switches cleanly between light, dark, and default pitch-black", () => {
  const light = deriveAdaptiveThemePalette({ themeColor: "#ffffff" });
  assert.equal(light.mode, "light");
  assert.equal(light.vars["--bg-base"], "#ffffff");
  assert.equal(light.vars["--text-strong"], "#09090b");
  assert.equal(light.vars["--accent"], "#09090b");
  assert.equal(light.vars["--accent-fg"], "#ffffff");

  const dark = deriveAdaptiveThemePalette({ themeColor: "#0d1117" });
  assert.equal(dark.mode, "dark");
  assert.equal(dark.vars["--bg-base"], "#0d1117");
  assert.equal(dark.vars["--text-strong"], "#ffffff");

  // No metadata -> null (keeps default pitch-black)
  assert.equal(deriveAdaptiveThemePalette({ themeColor: "", colorScheme: "" }), null);

  // Explicit light-only color-scheme without theme-color -> crisp light theme
  const lightScheme = deriveAdaptiveThemePalette({ themeColor: "", colorScheme: "light" });
  assert.equal(lightScheme.mode, "light");
  assert.equal(lightScheme.vars["--bg-base"], "#ffffff");

  // Dual scheme honors prefersLight
  assert.equal(deriveAdaptiveThemePalette({ colorScheme: "light dark", prefersLight: false }), null);
  assert.equal(deriveAdaptiveThemePalette({ colorScheme: "light dark", prefersLight: true }).mode, "light");
});

test("discoverWebMcpToolsInPage reads media-matched theme-color and color-scheme metadata", async () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;

  const makeMeta = (attrs) => ({
    getAttribute: (name) => attrs[name] ?? null,
  });

  try {
    globalThis.location = { href: "https://example.com/", origin: "https://example.com" };
    globalThis.window = {
      isSecureContext: true,
      matchMedia: (q) => ({ matches: q.includes("dark") }),
    };
    globalThis.document = {
      title: "Themed App",
      querySelectorAll: (sel) => {
        if (sel.includes("theme-color")) {
          return [
            makeMeta({ name: "theme-color", media: "(prefers-color-scheme: light)", content: "#ffffff" }),
            makeMeta({ name: "theme-color", media: "(prefers-color-scheme: dark)", content: "#0d1117" }),
          ];
        }
        return [];
      },
      querySelector: (sel) => {
        if (sel.includes("color-scheme")) {
          return makeMeta({ name: "color-scheme", content: "dark light" });
        }
        return null;
      },
    };

    const result = await discoverWebMcpToolsInPage();
    assert.deepEqual(result.theme, {
      themeColor: "#0d1117",
      colorScheme: "dark light",
    });
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.location = prevLocation;
  }
});
