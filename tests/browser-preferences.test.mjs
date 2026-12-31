import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const js = ts.transpileModule(
  readFileSync(
    new URL("../src/browser-preferences.ts", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
const {
  readBrowserPreference,
  saveBrowserPreference,
  storedLanguage,
  storedTheme,
} = await import(
  "data:text/javascript;base64," + Buffer.from(js).toString("base64")
);
function mockWindow(t, value) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "window", old);
    else delete globalThis.window;
  });
}
test("optional storage unavailable: reads default safely and writes are nonfatal", (t) => {
  mockWindow(t, {
    get localStorage() {
      throw new Error("storage blocked");
    },
  });
  assert.equal(readBrowserPreference("luminol-email"), null);
  assert.equal(storedLanguage(), "fr");
  assert.equal(storedTheme(), "light");
  assert.doesNotThrow(() => saveBrowserPreference("luminol-language", "ar"));
});
test("storage read supported but quota denied: valid preference retained and write is nonfatal", (t) => {
  mockWindow(t, {
    localStorage: {
      getItem: (k) => (k === "luminol-language" ? "en" : "dark"),
      setItem() {
        throw Error("quota");
      },
    },
  });
  assert.equal(storedLanguage(), "en");
  assert.equal(storedTheme(), "dark");
  assert.doesNotThrow(() => saveBrowserPreference("luminol-language", "ar"));
});
test("unknown stored choices use approved defaults rather than unsupported language or theme", (t) => {
  mockWindow(t, { localStorage: { getItem: () => "invalid" } });
  assert.equal(storedLanguage(), "fr");
  assert.equal(storedTheme(), "light");
});
test("known language/theme and optional remembered email round-trip", (t) => {
  const storage = new Map();
  mockWindow(t, {
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
    },
  });
  for (const lang of ["en", "fr", "ar"]) {
    saveBrowserPreference("luminol-language", lang);
    assert.equal(storedLanguage(), lang);
  }
  for (const theme of ["dark", "light"]) {
    saveBrowserPreference("luminol-theme", theme);
    assert.equal(storedTheme(), theme);
  }
  saveBrowserPreference("luminol-email", "synthetic@example.test");
  assert.equal(
    readBrowserPreference("luminol-email"),
    "synthetic@example.test",
  );
});
