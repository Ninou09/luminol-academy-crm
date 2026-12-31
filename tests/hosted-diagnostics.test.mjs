import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { createServer } from "node:http";

// Standalone synthetic hosted adapter: never load real tokens or cloud data.
process.env.VERCEL = "1";
process.env.DEMO_PASSWORD = "SyntheticHostedPassword!2026";
const { createHostedHandler } = await import("../server/hosted-handler.mjs");
const { run, one } = await import("../server/db.mjs");
const marker = "SYNTHETIC_PRIVATE_PROVIDER_REFERENCE";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function start(t, app, store) {
  const server = createServer(createHostedHandler(app, store));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await once(server, "close");
  });
  return `http://127.0.0.1:${server.address().port}`;
}
function capture(t) {
  const entries = [];
  t.mock.method(console, "error", (...args) => entries.push(args));
  return entries;
}
function checkReference(res, logs, stage) {
  const id = res.headers.get("x-request-id");
  assert.match(id || "", uuid);
  assert.match(JSON.stringify(logs), new RegExp(id));
  assert.match(JSON.stringify(logs), new RegExp(stage));
  assert.doesNotMatch(JSON.stringify(logs), new RegExp(marker));
}
function memoryStore() {
  let value = null,
    version = 0;
  return {
    async read() {
      return value
        ? { bytes: Buffer.from(value), etag: String(version) }
        : null;
    },
    async write(bytes, etag) {
      if (value && etag !== String(version)) {
        const e = new Error("Fake ETag mismatch");
        e.name = "BlobPreconditionFailedError";
        throw e;
      }
      value = Buffer.from(bytes);
      version++;
      return { etag: String(version) };
    },
  };
}
test("read outage mentioning an existing resource is not a write conflict", async (t) => {
  const logs = capture(t),
    app = express();
  app.get("/state", (_req, res) => res.json({ ok: true }));
  const base = await start(t, app, {
    read: async () => {
      throw new Error(`${marker}: remote resource already exists`);
    },
  });
  const res = await fetch(base + "/state");
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /No changes were acknowledged/);
  checkReference(res, logs, "snapshot-read");
});
test("hosted failure log omits private provider details and exposes only generated reference", async (t) => {
  const logs = capture(t),
    app = express();
  app.get("/state", (_req, res) => res.json({ ok: true }));
  const base = await start(t, app, {
    read: async () => {
      throw new Error(marker);
    },
  });
  const res = await fetch(base + "/state");
  assert.equal(res.status, 503);
  assert.doesNotMatch(JSON.stringify(await res.json()), new RegExp(marker));
  assert.doesNotMatch(JSON.stringify(logs), new RegExp(marker));
  checkReference(res, logs, "snapshot-read");
});
test("conditional save conflict remains 409 with no false success or raw exception", async (t) => {
  const logs = capture(t),
    app = express(),
    store = memoryStore();
  app.post("/save", (_req, res) => {
    run("UPDATE settings SET academy=? WHERE id=1", "Synthetic workspace");
    res.json({ ok: true });
  });
  store.write = async () => {
    const e = new Error(marker);
    e.name = "BlobPreconditionFailedError";
    throw e;
  };
  const base = await start(t, app, store),
    res = await fetch(base + "/save", { method: "POST" });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.ok, undefined);
  assert.match(body.error, /not saved/);
  checkReference(res, logs, "snapshot-write");
});
test("backup failure is logged without private details and stays unconfirmed until retry", async (t) => {
  const logs = capture(t),
    app = express(),
    store = memoryStore();
  let attempts = 0;
  app.get("/state", (_req, res) =>
    res.json({
      backup:
        one("SELECT value FROM meta WHERE key='last_backup_confirmed'")
          ?.value || "",
    }),
  );
  store.backup = async () => {
    attempts++;
    if (attempts === 1) throw new Error(marker);
  };
  const base = await start(t, app, store);
  const first = await fetch(base + "/state");
  assert.equal(first.status, 200);
  assert.equal((await first.json()).backup, "");
  const second = await fetch(base + "/state");
  assert.equal(second.status, 200);
  assert.equal((await second.json()).backup, "");
  assert.equal(attempts, 2);
  const third = await fetch(base + "/state");
  assert.equal(third.status, 200);
  assert.match((await third.json()).backup, /^\d{4}-\d{2}-\d{2}$/);
  assert.doesNotMatch(JSON.stringify(logs), new RegExp(marker));
  assert.match(JSON.stringify(logs), /crm_hosted_backup_unconfirmed/);
});
