import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Two distinct Express app instances and an isolated conditional snapshot
// store; no cloud credentials or real network provider calls.
process.env.VERCEL = "1";
process.env.SEED_SAMPLE_DATA = "0";
process.env.ADMIN_EMAIL = "synthetic-public-budget@example.test";
const password = randomBytes(24).toString("base64url");
process.env.ADMIN_PASSWORD = password;
const { createHostedHandler } = await import("../server/hosted-handler.mjs");
const { default: appA } = await import("../server/index.mjs?public-budget-a");
const { default: appB } = await import("../server/index.mjs?public-budget-b");

test(
  "separate hosted app instances share the durable public attempt budget",
  { timeout: 60000 },
  async (t) => {
    let snapshot = null,
      version = 0;
    const store = {
      async read() {
        return snapshot
          ? { bytes: Buffer.from(snapshot), etag: String(version) }
          : null;
      },
      async write(bytes, etag) {
        if (snapshot && etag !== String(version)) {
          const e = Error("Synthetic ETag conflict");
          e.name = "BlobPreconditionFailedError";
          throw e;
        }
        snapshot = Buffer.from(bytes);
        return { etag: String(++version) };
      },
    };
    const servers = [appA, appB].map((app) =>
      createServer(createHostedHandler(app, store)),
    );
    for (const s of servers) s.listen(0, "127.0.0.1");
    await Promise.all(servers.map((s) => once(s, "listening")));
    t.after(async () => {
      await Promise.all(
        servers.map(async (s) => {
          s.close();
          await once(s, "close");
        }),
      );
    });
    const urls = servers.map((s) => "http://127.0.0.1:" + s.address().port);
    let cookie = "";
    async function request(index, route, body, staff = true) {
      const res = await fetch(urls[index] + "/api" + route, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
          "x-vercel-forwarded-for": "192.0.2.41",
          ...(staff && cookie ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      });
      return {
        status: res.status,
        json: await res.json(),
        cookie: res.headers.get("set-cookie")?.split(";")[0],
      };
    }
    const login = await request(
      0,
      "/login",
      { email: process.env.ADMIN_EMAIL, password },
      false,
    );
    assert.equal(login.status, 200);
    cookie = login.cookie;
    const form = await request(1, "/forms", {
      title: "Synthetic hosted budget",
      fields: [
        {
          key: "p",
          label: "Phone",
          map: "phone",
          type: "phone",
          required: true,
        },
      ],
    });
    assert.equal(form.status, 200);
    const route = "/public/forms/" + form.json.slug;
    for (let i = 0; i < 5; i++)
      assert.equal(
        (await request(i % 2, route, { answers: {}, elapsed_ms: 3000 }, false))
          .status,
        400,
      );
    const blocked = await request(
      1,
      route,
      { answers: {}, elapsed_ms: 3000 },
      false,
    );
    assert.equal(blocked.status, 200);
    assert.deepEqual(blocked.json, { ok: true });
    for (let i = 0; i < 41; i++)
      assert.equal(
        (await request(i % 2, "/public/bot", { message: "" }, false)).status,
        400,
      );
    assert.equal(
      (await request(1, "/public/bot", { message: "" }, false)).status,
      429,
    );
    const folder = mkdtempSync(join(tmpdir(), "crm-public-budget-hosted-"));
    try {
      const path = join(folder, "synthetic.sqlite");
      writeFileSync(path, snapshot);
      const db = new DatabaseSync(path);
      try {
        const rows = db
          .prepare(
            "SELECT scope,COUNT(*) n FROM public_peer_budget GROUP BY scope ORDER BY scope",
          )
          .all();
        assert.deepEqual(
          rows.map(({ scope, n }) => [scope, n]),
          [
            ["bot", 41],
            ["form", 5],
          ],
        );
      } finally {
        db.close();
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
