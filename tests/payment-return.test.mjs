import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = readFileSync(
  new URL("../src/payment-return.tsx", import.meta.url),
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
  .outputText.replace(
    /from "(react\/jsx-runtime)"/g,
    (_match, spec) => `from "${pathToFileURL(require.resolve(spec)).href}"`,
  );
const { PaymentReturnNotice } = await import(
  "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
);

for (const [locale, title] of [
  ["en", "Payment status is not confirmed"],
  ["fr", "Le statut du paiement n’est pas confirmé"],
  ["ar", "حالة الدفع غير مؤكدة"],
]) {
  test(`unverified return notice is neutral and localized (${locale})`, () => {
    const html = renderToStaticMarkup(
      createElement(PaymentReturnNotice, { locale }),
    );
    assert.ok(html.includes(title));
    assert.match(html, /data-payment-unconfirmed/);
    assert.match(html, /role="status"/);
    assert.doesNotMatch(
      html,
      /Payment received|Paiement reçu|تم استلام الدفع|No money was taken|Aucun montant n’a été prélevé/i,
    );
    assert.doesNotMatch(html, /<button|<form|href=/);
  });
}

test("paid route does not use a query parameter or checkout redirect as proof", () => {
  const publicSource = readFileSync(
    new URL("../src/public.tsx", import.meta.url),
    "utf8",
  );
  const paidRoute = publicSource
    .split("export function PaidPage()")[1]
    .split("/** Public form")[0];
  assert.match(paidRoute, /<PaymentReturnNotice\s+locale=\{lang\}\s*\/>/);
  assert.doesNotMatch(
    paidRoute,
    /URLSearchParams|location\.search|Payment received|No money was taken|api\(/,
  );
});
