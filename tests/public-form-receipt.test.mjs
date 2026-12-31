import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const js = ts.transpileModule(
  readFileSync(
    new URL("../src/public-form-receipt.ts", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
const { hasSavedEnquiryReceipt, FORM_RETRY_WINDOW_MS, FORM_MIN_ELAPSED_MS } =
  await import(
    "data:text/javascript;base64," + Buffer.from(js).toString("base64")
  );
test("an enquiry requires an explicit positive contact and opportunity receipt", () => {
  const good = { ok: true, contact_id: 32, opportunity_id: 44 };
  for (const body of [
    null,
    {},
    [],
    { ok: true },
    { ...good, ok: false },
    { ...good, contact_id: 0 },
    { ...good, opportunity_id: "44" },
    { ...good, opportunity_id: 1.5 },
    { ...good, contact_id: -1 },
    { ...good, contact_id: Number.MAX_SAFE_INTEGER + 1 },
  ])
    assert.equal(hasSavedEnquiryReceipt(body), false);
  assert.equal(hasSavedEnquiryReceipt(good), true);
  assert.equal(FORM_RETRY_WINDOW_MS, 50 * 60 * 1000);
  assert.equal(FORM_MIN_ELAPSED_MS, 2500);
});
