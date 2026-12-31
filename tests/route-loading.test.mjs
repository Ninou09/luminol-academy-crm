import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = readFileSync(
  new URL("../src/render-recovery.tsx", import.meta.url),
  "utf8",
);
const compiled = ts
  .transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  })
  .outputText.replace('import "./render-recovery.css";', "")
  .replace(
    /from "(react(?:\/jsx-runtime)?)"/g,
    (_match, spec) => `from "${pathToFileURL(require.resolve(spec)).href}"`,
  );
const { RouteLoadingScreen } = await import(
  "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
);

test("route-level chunks are lazy and the error boundary covers suspense", () => {
  const entry = readFileSync(
    new URL("../src/main.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(entry, /\bfrom\s+["']\.\/(?:App|booking|public)["']/);
  for (const [component, path] of [
    ["App", "App"],
    ["BookingPage", "booking"],
    ["ResetPage", "public"],
    ["VerifyPage", "public"],
    ["PortalPage", "public"],
    ["FeedbackPage", "public"],
    ["PaidPage", "public"],
    ["IntakePage", "public"],
    ["PublicFormPage", "public"],
    ["PublicChatPage", "public"],
  ]) {
    assert.match(
      entry,
      new RegExp(
        `const ${component} = React\\.lazy\\(\\s*\\(\\)\\s*=>\\s*import\\("\\./${path}"\\)`,
      ),
    );
  }
  assert.match(
    entry,
    /<RenderRecoveryBoundary>\s*<React\.Suspense fallback=\{<RouteLoadingScreen\s*\/>\}>[\s\S]*<\/React\.Suspense>\s*<\/RenderRecoveryBoundary>/,
  );
});

for (const [locale, text] of [
  ["en", "Opening your page…"],
  ["fr", "Ouverture de votre page…"],
  ["ar", "جارٍ فتح صفحتك…"],
]) {
  test(`loading fallback is localized and noninteractive (${locale})`, () => {
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;
    try {
      globalThis.window = {
        localStorage: {
          getItem: (key) => (key === "luminol-language" ? locale : "dark"),
        },
      };
      globalThis.document = { documentElement: { lang: "fr", dataset: {} } };
      const html = renderToStaticMarkup(createElement(RouteLoadingScreen));
      assert.ok(html.includes(text));
      assert.ok(html.includes(`lang="${locale}"`));
      assert.ok(html.includes(`dir="${locale === "ar" ? "rtl" : "ltr"}"`));
      assert.ok(html.includes('data-theme="dark"'));
      assert.ok(html.includes('role="status"'));
      assert.ok(html.includes('aria-live="polite"'));
      assert.doesNotMatch(html, /<button|<form|href=/);
    } finally {
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
      if (originalDocument === undefined) delete globalThis.document;
      else globalThis.document = originalDocument;
    }
  });
}

test("production entry JavaScript stays within the route-split budget", (t) => {
  const dist = new URL("../dist/", import.meta.url);
  const index = new URL("index.html", dist);
  if (!existsSync(index)) {
    t.skip("Build first to check the production JavaScript budget.");
    return;
  }
  const html = readFileSync(index, "utf8");
  const entries = [
    ...html.matchAll(/<script[^>]+src="([^"]+\.js)"/g),
    ...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+\.js)"/g),
  ].map((match) => match[1]);
  assert.ok(entries.length > 0, "missing production script");
  const size = [...new Set(entries)].reduce((total, asset) => {
    assert.match(asset, /^\/assets\/[\w.-]+\.js$/);
    return total + readFileSync(new URL(asset.slice(1), dist)).length;
  }, 0);
  // Current measured production entry is 229,351 bytes. Allow reasonable
  // headroom without permitting the previous one-megabyte eager bundle.
  assert.ok(
    size <= 300_000,
    `Initial JavaScript is ${size} bytes; budget 300000`,
  );
});
