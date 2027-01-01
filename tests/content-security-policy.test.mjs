import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { productionContentSecurityPolicy } from "../server/content-security-policy.mjs";

test("static and server CSP agree; script and credentials stay same-origin", () => {
  const config = JSON.parse(
    readFileSync(new URL("../vercel.json", import.meta.url)),
  );
  const global = config.headers.find((rule) => rule.source === "/:path*");
  assert.equal(
    global.headers.find((h) => h.key === "Content-Security-Policy").value,
    productionContentSecurityPolicy,
  );
  const directives = Object.fromEntries(
    productionContentSecurityPolicy
      .split("; ")
      .map((line) => [line.split(" ")[0], line.split(" ").slice(1)]),
  );
  for (const directive of [
    "default-src",
    "script-src",
    "connect-src",
    "base-uri",
    "form-action",
    "frame-src",
  ])
    assert.deepEqual(directives[directive], ["'self'"]);
  assert.deepEqual(directives["object-src"], ["'none'"]);
  assert.ok(directives["img-src"].includes("data:"));
  assert.ok(directives["style-src"].includes("'unsafe-inline'"));
});

test("static frame policy keeps public embeds available and other routes private", () => {
  const config = JSON.parse(
    readFileSync(new URL("../vercel.json", import.meta.url)),
  );
  const protection = config.headers.find((rule) =>
    rule.headers.some((h) => h.key === "X-Frame-Options"),
  );
  assert.equal(protection.headers[0].value, "SAMEORIGIN");
  const matcher = new RegExp("^" + protection.source + "$");
  for (const route of [
    "/",
    "/portal/private",
    "/reset",
    "/book",
    "/api/state",
    "/settings",
    "/F/form",
  ])
    assert.equal(matcher.test(route), true, route);
  for (const route of ["/f/form", "/chat", "/chat/embed"])
    assert.equal(matcher.test(route), false, route);
});
