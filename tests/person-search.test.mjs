import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
const { outputText } = ts.transpileModule(
  await readFile(new URL("../src/types.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  },
);
const { matchesPerson } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

const person = {
  id: 1,
  name: "Fátima Élodie",
  email: "synthetic.test@example.invalid",
  phone: "+213 555 001 234",
};
const arabic = {
  id: 2,
  name: "أَمِينَة الهادي",
  email: "arabic@example.invalid",
  phone: "",
};

test("matches French names without requiring the original accents", () => {
  assert.equal(matchesPerson(person, "fatima elodie"), true);
  assert.equal(matchesPerson(person, "ÉLODIE"), true);
});
test("matches Arabic names without requiring the original Alef and diacritics", () => {
  assert.equal(matchesPerson(arabic, "امينة"), true);
  assert.equal(matchesPerson(arabic, "أمينة الهادي"), true);
});
test("retains case-insensitive exact email and normalized phone lookup without matching unrelated punctuation", () => {
  assert.equal(matchesPerson(person, "SYNTHETIC.TEST@EXAMPLE.INVALID"), true);
  assert.equal(matchesPerson(person, "0555001234"), true);
  assert.equal(matchesPerson(person, "555 001"), true);
  assert.equal(matchesPerson(person, "."), true); // existing email contains a dot
  assert.equal(matchesPerson(person, "???"), false);
  assert.equal(
    matchesPerson({ id: 3, name: "Synthetic account" }, "undefined"),
    false,
  );
  assert.equal(matchesPerson(person, "different name"), false);
});
