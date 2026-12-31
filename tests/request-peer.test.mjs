import assert from "node:assert/strict";
import { test } from "node:test";
import { requestPeer } from "../server/request-peer.mjs";
const req = (headers = {}, remoteAddress = "::ffff:127.0.0.1") => ({
  headers,
  socket: { remoteAddress },
});
test("standalone rate limits ignore caller-controlled forwarding headers", () => {
  assert.equal(
    requestPeer(
      req({
        "x-real-ip": "192.0.2.1",
        "x-forwarded-for": "198.51.100.1",
        "x-vercel-forwarded-for": "203.0.113.1",
      }),
      false,
    ),
    "127.0.0.1",
  );
});
test("hosted platform address is validated and preferred", () => {
  assert.equal(
    requestPeer(
      req({
        "x-vercel-forwarded-for": "203.0.113.1",
        "x-real-ip": "192.0.2.1",
      }),
      true,
    ),
    "203.0.113.1",
  );
  assert.equal(
    requestPeer(req({ "x-real-ip": "2001:DB8::2" }), true),
    "2001:db8::2",
  );
  for (const value of ["spoof", "192.0.2.1,192.0.2.2", ["192.0.2.1"], null])
    assert.equal(
      requestPeer(
        req({ "x-vercel-forwarded-for": value, "x-real-ip": value }),
        true,
      ),
      "127.0.0.1",
    );
  assert.equal(requestPeer({ headers: {}, socket: {} }, true), "unknown");
});
