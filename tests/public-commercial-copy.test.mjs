import assert from "node:assert/strict";
import { test } from "node:test";
import {
  containsCommercialDetails,
  publicCommercialCopy,
  quoteNotice,
} from "../server/public-commercial-copy.mjs";

test("public monetary guard covers supported languages and preserves ordinary time and duration", () => {
  for (const value of [
    "Synthetic: 1 234 DA",
    "Synthetic price €42",
    "تكلفة ١٥٠٠ د.ج",
    "Réduction 15 %",
    "Synthetic bank account reference",
    "Synthetic RIB reference",
    "سعر ٥٠٠ دينار",
  ]) {
    assert.equal(containsCommercialDetails(value), true);
    assert.equal(
      publicCommercialCopy(value, "Staff confirms the details"),
      "Staff confirms the details",
    );
  }
  for (const value of [
    "Monday 09:00 to 17:00",
    "Programme de 12 heures",
    "4 séances",
    "من الساعة 9 إلى 17",
    "Tarif à confirmer avec l’académie",
  ]) {
    assert.equal(containsCommercialDetails(value), false);
    assert.equal(publicCommercialCopy(value), value);
  }
  for (const lang of ["en", "fr", "ar"])
    assert.equal(/\p{N}/u.test(quoteNotice(lang)), false);
});
