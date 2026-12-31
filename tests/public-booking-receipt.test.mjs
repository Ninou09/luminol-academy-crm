import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const js = ts.transpileModule(
  readFileSync(new URL("../src/booking-receipt.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
const { bookingReceipt, bookingDays, BOOKING_RETRY_WINDOW_MS } = await import(
  "data:text/javascript;base64," + Buffer.from(js).toString("base64")
);
const day = "2027-01-03",
  time = "09:00",
  valid = { ok: true, id: 22, day, time, staff: "Synthetic staff" };
test("requires a truthful, matching positive booking receipt", () => {
  for (const body of [
    null,
    {},
    [],
    { ok: true },
    { ...valid, ok: false },
    { ...valid, id: 0 },
    { ...valid, id: "22" },
    { ...valid, day: "2027-01-04" },
    { ...valid, time: "10:00" },
    { ...valid, staff: "  " },
    { ...valid, day: "2027-02-31" },
    { ...valid, time: "99:00" },
  ])
    assert.equal(bookingReceipt(body, day, time), null);
  assert.deepEqual(bookingReceipt(valid, day, time), valid);
  assert.equal(BOOKING_RETRY_WINDOW_MS, 50 * 60 * 1000);
});
test("does not render malformed or contradictory availability", () => {
  const good = { days: [{ day, slots: [{ time, staff: [1] }] }] };
  assert.deepEqual(bookingDays(good), good.days);
  assert.deepEqual(bookingDays({ days: [] }), []);
  for (const v of [
    null,
    {},
    { days: null },
    { days: [{ day: "2027-02-31", slots: [] }] },
    { days: [{ day, slots: [{ time: "25:00", staff: [1] }] }] },
    { days: [{ day, slots: [{ time, staff: [] }] }] },
    { days: [{ day, slots: [{ time, staff: ["1"] }] }] },
    { days: [good.days[0], good.days[0]] },
    { days: [{ day, slots: [good.days[0].slots[0], good.days[0].slots[0]] }] },
  ])
    assert.equal(bookingDays(v), null);
});
