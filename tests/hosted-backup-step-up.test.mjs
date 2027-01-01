import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

// Independent, synthetic hosted store. No cloud token or real backup.
process.env.VERCEL = "1";
process.env.SEED_SAMPLE_DATA = "0";
process.env.ADMIN_EMAIL = "synthetic-hosted-backup@example.test";
const password = randomBytes(24).toString("base64url");
process.env.ADMIN_PASSWORD = password;
const { createHostedHandler } = await import("../server/hosted-handler.mjs");
const { default: app } = await import("../server/index.mjs");

test(
  "hosted backup confirmation persists across snapshot requests and a failed CAS never releases the file",
  { timeout: 30000 },
  async (t) => {
    let snapshot = null,
      version = 0,
      rejectWrite = false;
    const store = {
      async read() {
        return snapshot
          ? { bytes: Buffer.from(snapshot), etag: String(version) }
          : null;
      },
      async write(bytes, etag) {
        if (rejectWrite || (snapshot && etag !== String(version))) {
          const error = new Error("Synthetic ETag conflict");
          error.name = "BlobPreconditionFailedError";
          throw error;
        }
        snapshot = Buffer.from(bytes);
        return { etag: String(++version) };
      },
    };
    const servers = [
      createServer(createHostedHandler(app, store)),
      createServer(createHostedHandler(app, store)),
    ];
    for (const server of servers) server.listen(0, "127.0.0.1");
    await Promise.all(servers.map((server) => once(server, "listening")));
    t.after(async () => {
      await Promise.all(
        servers.map(async (server) => {
          server.close();
          await once(server, "close");
        }),
      );
    });
    const bases = servers.map(
      (server) => "http://127.0.0.1:" + server.address().port,
    );
    const login = await fetch(bases[0] + "/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const download = async (index, body) => {
      const res = await fetch(bases[index] + "/api/admin/backup", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = Buffer.from(await res.arrayBuffer());
      return {
        status: res.status,
        data,
        contentType: res.headers.get("content-type"),
      };
    };
    rejectWrite = true;
    const conflict = await download(1, { password });
    assert.equal(conflict.status, 409);
    assert.notEqual(
      conflict.data.subarray(0, 15).toString(),
      "SQLite format 3",
    );
    rejectWrite = false;
    const saved = await download(0, { password });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.subarray(0, 15).toString(), "SQLite format 3");
    for (let i = 0; i < 8; i++) {
      const bad = await download(i % 2, { password: "wrong" });
      assert.equal(bad.status, 401);
      assert.ok(bad.contentType.includes("application/json"));
    }
    assert.equal((await download(1, { password })).status, 429);
    // Expiry is covered by the isolated local fixture.
  },
);
