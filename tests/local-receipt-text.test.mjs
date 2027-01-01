import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReceipt } from "../src/receipt-text.ts";

test("local receipt suggestions support French and Arabic decimal separators", () => {
  for (const text of [
    "Montant: 1 234,50 DZD\nDate: 31/12/2026\nREF: TEST-12345",
    "Amount: 1,234.50 DA\nDate: 2026-12-31\nReference: TEST-12345",
    "المبلغ: ١٬٢٣٤٫٥٠ دج\nالتاريخ: ٣١/١٢/٢٠٢٦\nالمرجع: TEST-12345",
  ])
    assert.deepEqual(parseReceipt(text), {
      amount: 1234.5,
      date: "2026-12-31",
      reference: "TEST-12345",
    });
});

test("ambiguous receipt text does not select a payment amount or date", () => {
  const unrelated = "Account: 0123456\n3 450 DZD\nDate: 31/02/2026";
  assert.deepEqual(parseReceipt(unrelated), {
    amount: null,
    date: null,
    reference: null,
  });
  assert.equal(parseReceipt("Amount: 123.45\nTotal: 125.45").amount, null);
  assert.equal(parseReceipt("Amount: 1,234,50").amount, null);
  assert.equal(parseReceipt("Amount: 1 234.567,90").amount, null);
  assert.equal(parseReceipt("Date: 01/01/2026\nDate: 02/01/2026").date, null);
  assert.equal(
    parseReceipt("REF: TEST-12345\nREF: TEST-98765").reference,
    null,
  );
  assert.equal(parseReceipt("Amount: 0").amount, null);
});

test("receipt recognition is bounded; repeated equal suggestions are harmless", () => {
  assert.equal(parseReceipt("Amount: 123\nTotal: 123").amount, 123);
  assert.equal(parseReceipt(" ".repeat(4001) + "Amount: 800").amount, null);
});
