import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Independent ephemeral database. No inherited provider credentials.
test(
  "standalone public rate limits do not trust client-supplied forwarding headers",
  { timeout: 60000 },
  async (t) => {
    const password = randomBytes(24).toString("base64url");
    const ownerEmail = "rate-limit-owner@example.test";
    const fixtureDir = mkdtempSync(join(tmpdir(), "luminol-rate-limit-"));
    const fixtureDb = join(fixtureDir, "fixture.sqlite");
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        VERCEL: "0",
        CRM_DB: fixtureDb,
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: ownerEmail,
        ADMIN_PASSWORD: password,
        PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        const kill = setTimeout(() => child.kill("SIGKILL"), 2000);
        try {
          await exited;
        } finally {
          clearTimeout(kill);
        }
      }
      rmSync(fixtureDir, { recursive: true, force: true });
    });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Fixture startup timeout")),
        15000,
      );
      lines.on("line", (line) => {
        const m = line.match(
          /^Luminol Academy CRM: (http:\/\/127\.0\.0\.1:\d+)$/,
        );
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(Error("Fixture exited before ready"));
      });
    });
    let cookie = "";
    async function request(
      path,
      {
        body,
        method = body === undefined ? "GET" : "POST",
        key = randomUUID(),
        staff = true,
        forwarded,
      } = {},
    ) {
      const res = await fetch(base + "/api" + path, {
        method,
        headers: {
          ...(staff && cookie ? { cookie } : {}),
          ...(forwarded ? { "x-real-ip": forwarded } : {}),
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/json",
                ...(key ? { "idempotency-key": key } : {}),
              }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      });
      return {
        status: res.status,
        json: await res.json(),
        cookie: res.headers.get("set-cookie")?.split(";")[0],
      };
    }
    const login = await request("/login", {
      body: { email: ownerEmail, password },
      staff: false,
    });
    assert.equal(login.status, 200);
    cookie = login.cookie;
    const form = await request("/forms", {
      body: {
        title: "Synthetic rate-limited form",
        service: "Other",
        fields: [
          {
            key: "n",
            label: "Name",
            type: "text",
            required: true,
            map: "name",
          },
          {
            key: "p",
            label: "Phone",
            type: "phone",
            required: true,
            map: "phone",
          },
        ],
      },
    });
    assert.equal(form.status, 200);
    await request("/booking/settings", {
      method: "PATCH",
      body: {
        booking_enabled: true,
        booking_intro: "Synthetic",
        booking_notice_hours: 0,
      },
    });
    await t.test("booking quota uses the actual peer", async () => {
      const responses = [];
      for (let i = 1; i <= 9; i++)
        responses.push(
          (
            await request("/public/booking", {
              body: {},
              staff: false,
              forwarded: `192.0.2.${i}`,
            })
          ).status,
        );
      assert.deepEqual(
        responses,
        [400, 400, 400, 400, 400, 400, 400, 400, 429],
      );
    });
    await t.test(
      "staff login cannot prematurely clear the one-hour booking quota",
      async () => {
        const sqlite = new DatabaseSync(fixtureDb);
        try {
          const update = sqlite
            .prepare(
              "UPDATE login_attempts SET window_start=? WHERE ip_hash LIKE 'book:%'",
            )
            .run(Date.now() - 15 * 60 * 1000);
          assert.equal(Number(update.changes), 1);
        } finally {
          sqlite.close();
        }
        assert.equal(
          (
            await request("/login", {
              body: { email: ownerEmail, password },
              staff: false,
            })
          ).status,
          200,
        );
        assert.equal(
          (await request("/public/booking", { body: {}, staff: false })).status,
          429,
        );
      },
    );
    await t.test(
      "booking quota expires at its own one-hour window",
      async () => {
        const sqlite = new DatabaseSync(fixtureDb);
        try {
          const update = sqlite
            .prepare(
              "UPDATE login_attempts SET window_start=? WHERE ip_hash LIKE 'book:%'",
            )
            .run(Date.now() - 61 * 60 * 1000);
          assert.equal(Number(update.changes), 1);
        } finally {
          sqlite.close();
        }
        assert.equal(
          (await request("/public/booking", { body: {}, staff: false })).status,
          400,
        );
      },
    );
    await t.test("public form quota uses the actual peer", async () => {
      const responses = [];
      for (let i = 1; i <= 6; i++)
        responses.push(
          await request(`/public/forms/${form.json.slug}`, {
            body: { answers: {}, elapsed_ms: 3000 },
            staff: false,
            forwarded: `192.0.2.${i}`,
          }),
        );
      assert.deepEqual(
        responses.map((r) => r.status),
        [400, 400, 400, 400, 400, 200],
      );
      assert.deepEqual(responses[5].json, { ok: true });
    });
    await t.test("public bot quota uses the actual peer", async () => {
      const responses = [];
      for (let i = 1; i <= 42; i++)
        responses.push(
          (
            await request("/public/bot", {
              body: { message: "Synthetic", name: "Synthetic", phone: "x" },
              staff: false,
              forwarded: `192.0.2.${i}`,
            })
          ).status,
        );
      assert.deepEqual(responses, [...Array(41).fill(400), 429]);
    });
  },
);
