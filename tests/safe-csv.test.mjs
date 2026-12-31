import test from "node:test";
import assert from "node:assert/strict";
import { quoteCsvCell, serializeCsv } from "../shared/safe-csv.mjs";

test("CSV protects formula-like text, full-width markers, leading spaces and control characters", () => {
  for (const value of [
    "=1+2",
    "+12",
    "-12",
    "@fixture",
    "＝1+2",
    "＋12",
    "－3",
    "＠fixture",
    " \t=1+2",
    "\rfixture",
    "\nfixture",
    "\u200F=1+2",
    "\u00A0=1+2",
  ]) {
    assert.equal(quoteCsvCell(value), `"'${value}"`);
  }
  assert.equal(quoteCsvCell("Fátima العربية"), '"Fátima العربية"');
  assert.equal(
    quoteCsvCell('Synthetic, "quoted"; record'),
    '"Synthetic, ""quoted""; record"',
  );
  assert.equal(quoteCsvCell(null), '""');
  assert.equal(quoteCsvCell("'＝1+2"), '"\'＝1+2"');
});
test("CSV preserves real numeric amounts and never confuses negative user-provided strings with typed numbers", () => {
  assert.equal(quoteCsvCell(-25), '"-25"');
  assert.equal(quoteCsvCell(123.45), '"123.45"');
  assert.equal(quoteCsvCell("-25"), '"\'-25"');
  assert.equal(quoteCsvCell("+213555001234"), '"\'+213555001234"');
  assert.equal(
    serializeCsv([["اسم", "Montant"], ["＝1+2", -25], []], ";"),
    '\uFEFF"اسم";"Montant"\r\n"\'＝1+2";"-25"\r\n',
  );
  assert.equal(
    serializeCsv([
      ["One", "Two"],
      ["a,b", ';"c'],
    ]),
    '\uFEFF"One","Two"\r\n"a,b",";""c"',
  );
  assert.throws(() => serializeCsv([["x"]], "|"), /Unsupported/);
});
