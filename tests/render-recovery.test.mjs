import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = readFileSync(
  new URL("../src/render-recovery.tsx", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const moduleSource = compiled
  .replace('import "./render-recovery.css";', "")
  .replace(
    /from "(react(?:\/jsx-runtime)?)"/g,
    (_match, spec) => `from "${pathToFileURL(require.resolve(spec)).href}"`,
  );
const { RenderRecoveryBoundary } = await import(
  "data:text/javascript;base64," + Buffer.from(moduleSource).toString("base64")
);

test("CRM entry wraps both public and staff routes without exposing raw crashes", () => {
  const entry = readFileSync(
    new URL("../src/main.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    entry,
    /<RenderRecoveryBoundary>[\s\S]*<BookingPage\s*\/>[\s\S]*<App\s*\/>[\s\S]*<\/RenderRecoveryBoundary>/,
  );
  assert.match(
    entry,
    /onCaughtError:\s*\(\)\s*=>\s*console\.error\("crm_render_recovery"\)/,
  );
  assert.deepEqual(
    RenderRecoveryBoundary.getDerivedStateFromError(
      new Error("synthetic private detail"),
    ),
    { failed: true },
  );
});

for (const [locale, title] of [
  ["en", "We could not load this page"],
  ["fr", "Impossible de charger cette page"],
  ["ar", "تعذّر تحميل هذه الصفحة"],
]) {
  test(`recovery is clear, translated and has one deliberate reload (${locale})`, () => {
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;
    try {
      globalThis.window = {
        localStorage: {
          getItem: (key) => (key === "luminol-language" ? locale : "dark"),
        },
      };
      globalThis.document = { documentElement: { lang: "fr", dataset: {} } };
      const boundary = new RenderRecoveryBoundary({
        children: "Synthetic original view",
      });
      assert.equal(boundary.render(), "Synthetic original view");
      boundary.state = RenderRecoveryBoundary.getDerivedStateFromError();
      const html = renderToStaticMarkup(boundary.render());
      assert.ok(html.includes(title));
      assert.ok(html.includes(`lang="${locale}"`));
      assert.ok(html.includes(`dir="${locale === "ar" ? "rtl" : "ltr"}"`));
      assert.ok(html.includes('data-theme="dark"'));
      assert.ok(html.includes('role="alert"'));
      assert.ok(html.includes('type="button"'));
      assert.ok(!html.includes("Synthetic original view"));
      assert.ok(!html.includes("synthetic private detail"));
      assert.ok(!html.includes("<form"));
    } finally {
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
      if (originalDocument === undefined) delete globalThis.document;
      else globalThis.document = originalDocument;
    }
  });
}
