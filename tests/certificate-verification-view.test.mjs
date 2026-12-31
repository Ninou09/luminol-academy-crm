import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const js = ts.transpileModule(
  readFileSync(
    new URL("../src/certificate-verification.ts", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
const { decodeCertificateView } = await import(
  "data:text/javascript;base64," + Buffer.from(js).toString("base64")
);
const code = "ABCDEF012345";
const valid = {
  valid: true,
  code,
  student: "Synthetic student",
  program: "Synthetic program",
  cohort: "Synthetic cohort",
  academy: "Synthetic academy",
  level: "B1",
  completed_at: "",
  issued_at: "2026-11-20T12:00:00.000Z",
};
test("only explicit not-found responses show a negative certificate result", () => {
  for (const value of [
    null,
    [],
    {},
    { valid: "false" },
    { valid: 0 },
    { valid: true },
    { valid: null },
  ])
    assert.deepEqual(decodeCertificateView(value, code), {
      kind: "unavailable",
    });
  assert.deepEqual(decodeCertificateView({ valid: false }, code), {
    kind: "not-found",
  });
});
test("a positive result needs matching code, truthful display fields and a valid date", () => {
  for (const value of [
    { ...valid, code: "AAAAAAAAAAAA" },
    { ...valid, student: "" },
    { ...valid, student: [] },
    { ...valid, academy: null },
    { ...valid, issued_at: "invalid" },
    { ...valid, completed_at: "invalid" },
  ])
    assert.deepEqual(decodeCertificateView(value, code), {
      kind: "unavailable",
    });
  const result = decodeCertificateView(valid, code.toLowerCase());
  assert.equal(result.kind, "valid");
  assert.equal(result.code, code);
  assert.equal(result.date, valid.issued_at);
  assert.equal(
    decodeCertificateView(
      { ...valid, completed_at: "2026-10-19T13:00:00.000Z" },
      code,
    ).date,
    "2026-10-19T13:00:00.000Z",
  );
});
