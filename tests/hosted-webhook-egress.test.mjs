import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";

// Exercise the real event pump in hosted mode against an isolated in-memory DB.
// Fetch is a recorder only: no traffic is sent to any external destination.
process.env.VERCEL = "1";
process.env.SEED_SAMPLE_DATA = "0";
process.env.ADMIN_EMAIL = "synthetic-egress@example.test";
process.env.ADMIN_PASSWORD = randomBytes(24).toString("base64url");
const { withDatabase, initializeDatabase, insert, one, now } =
  await import("../server/db.mjs");
const { pumpEvents } = await import("../server/platform.mjs");

test("hosted event pump must never send a signed event to a loopback/private endpoint", async (t) => {
  const connection = new DatabaseSync(":memory:");
  connection.exec("PRAGMA foreign_keys=ON");
  t.after(() => connection.close());
  const seen = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    seen.push({ url: String(url), method: options?.method });
    return new Response("synthetic response", { status: 200 });
  };
  t.after(() => {
    globalThis.fetch = previous;
  });
  await withDatabase(connection, async () => {
    initializeDatabase();
    const hook = insert("webhooks", {
      url: "https://127.0.0.1:1/synthetic",
      events: JSON.stringify(["contact.created"]),
      secret: randomBytes(24).toString("hex"),
      active: 1,
      created_at: now(),
    });
    await pumpEvents(); // Initialize the event cursor only.
    insert("contacts", {
      name: "Synthetic test contact",
      email: "synthetic-contact@example.test",
      created_at: now(),
    });
    await pumpEvents();
    assert.equal(
      seen.length,
      0,
      "private addresses must fail before any transport call",
    );
    assert.equal(
      one("SELECT last_status FROM webhooks WHERE id=?", hook).last_status,
      "error",
    );
  });
});

const { EventEmitter } = await import("node:events");
const {
  isPublicWebhookAddress,
  hostedWebhookEndpointAllowed,
  resolveHostedWebhook,
  postHostedWebhook,
} = await import("../server/hosted-webhook-network.mjs");

test("hosted direct and DNS answers reject nonpublic and ambiguous address families", async () => {
  const blocked = [
    "0.0.0.0",
    "10.10.0.1",
    "100.64.1.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:8.8.8.8",
    "64:ff9b::a9fe:a9fe",
    "fc00::1",
    "fe80::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "3fff::1",
  ];
  for (const address of blocked)
    assert.equal(isPublicWebhookAddress(address), false, address);
  for (const address of ["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"])
    assert.equal(isPublicWebhookAddress(address), true, address);
  for (const address of [
    "https://127.0.0.1:1/path",
    "https://[::1]/path",
    "https://2130706433/",
    "http://example.test/",
    "https://user:synthetic@example.test/",
    "https://example.test/#fragment",
  ])
    assert.equal(hostedWebhookEndpointAllowed(address), false, address);
  assert.equal(hostedWebhookEndpointAllowed("https://example.test/hook"), true);
  for (const answers of [
    [],
    [null],
    [{ address: "127.0.0.1", family: 4 }],
    [
      { address: "8.8.8.8", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ],
    [{ address: "8.8.8.8", family: 6 }],
  ]) {
    await assert.rejects(
      resolveHostedWebhook("https://example.test/hook", {
        lookup: async () => answers,
      }),
      /resolution is not permitted/,
    );
  }
  let calls = 0;
  const direct = await resolveHostedWebhook("https://8.8.8.8/hook", {
    lookup: async () => {
      calls++;
      throw new Error("must not resolve a literal");
    },
  });
  assert.equal(calls, 0);
  assert.equal(direct.address, "8.8.8.8");
  const dual = await resolveHostedWebhook("https://example.test/hook", {
    lookup: async () => [
      { address: "2001:4860:4860::8888", family: 6 },
      { address: "8.8.8.8", family: 4 },
    ],
  });
  assert.equal(dual.family, 4);
  const ipv6 = await resolveHostedWebhook("https://example.test/hook", {
    lookup: async () => [{ address: "2001:4860:4860::8888", family: 6 }],
  });
  assert.equal(ipv6.family, 6);
});

test("transport uses one validated address, keeps original TLS hostname, refuses redirects and does not retry DNS", async () => {
  let dnsCalls = 0,
    requestCalls = 0,
    lookupCalls = 0;
  const lookup = async (host, options) => {
    dnsCalls++;
    assert.equal(host, "example.test");
    assert.equal(options.all, true);
    return [{ address: "8.8.8.8", family: 4 }];
  };
  const body = JSON.stringify({ event: "fictional" }),
    headers = {
      "Content-Type": "application/json",
      "X-Luminol-Signature": "synthetic-signature",
    };
  function transport(code) {
    return (url, options, callback) => {
      requestCalls++;
      assert.equal(url.hostname, "example.test");
      assert.equal(url.protocol, "https:");
      assert.equal(options.agent, false);
      assert.equal(options.rejectUnauthorized, undefined);
      assert.equal(
        options.headers["X-Luminol-Signature"],
        headers["X-Luminol-Signature"],
      );
      assert.equal(options.headers["Content-Length"], Buffer.byteLength(body));
      const req = new EventEmitter();
      req.end = (value) => {
        assert.equal(value, body);
        options.lookup(url.hostname, { all: true }, (error, addresses) => {
          lookupCalls++;
          assert.ifError(error);
          assert.deepEqual(addresses, [{ address: "8.8.8.8", family: 4 }]);
          const res = new EventEmitter();
          res.statusCode = code;
          res.destroy = () => {};
          callback(res);
        });
      };
      return req;
    };
  }
  assert.equal(
    await postHostedWebhook(
      "https://example.test/hook",
      { body, headers },
      { lookup, request: transport(200) },
    ),
    "200",
  );
  await assert.rejects(
    postHostedWebhook(
      "https://example.test/hook",
      { body, headers },
      { lookup, request: transport(307) },
    ),
    /Unexpected webhook response/,
  );
  assert.deepEqual([dnsCalls, requestCalls, lookupCalls], [2, 2, 2]);
  await assert.rejects(
    postHostedWebhook(
      "https://example.test/hook",
      { body, headers },
      {
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        request: () => {
          throw new Error("transport must not start");
        },
      },
    ),
    /resolution is not permitted/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    resolveHostedWebhook("https://example.test/hook", {
      signal: controller.signal,
      lookup: async () => {
        throw new Error("lookup must not start");
      },
    }),
    { name: "AbortError" },
  );
});
