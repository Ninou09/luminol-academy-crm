import assert from "node:assert/strict";
import { test } from "node:test";
import { portalCheckoutUrl } from "../src/portal-checkout-receipt.ts";

test("private portal checkout requires an explicit ID and safe HTTPS URL", () => {
  for (const receipt of [
    null,
    [],
    {},
    { url: "https://checkout.test/x" },
    { id: "", url: "https://checkout.test/x" },
    { id: "fake", url: "http://checkout.test/x" },
    { id: "fake", url: "javascript:alert(1)" },
    { id: "fake", url: "data:text/html,test" },
    { id: "fake", url: "/relative" },
    { id: "fake", url: "https://user:pass@checkout.test/x" },
    { id: "fake", url: null },
  ])
    assert.equal(portalCheckoutUrl(receipt), null);
  assert.equal(
    portalCheckoutUrl({
      id: "synthetic-checkout",
      url: "https://checkout.test/x",
    }),
    "https://checkout.test/x",
  );
});
