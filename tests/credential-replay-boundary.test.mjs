import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test(
  "credential issuance is once-only and cached responses contain no bearer credentials",
  { timeout: 60000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "crm-credential-replay-"));
    const database = join(folder, "synthetic.sqlite");
    const password = randomBytes(24).toString("base64url");
    const email = "credential-owner@example.test";
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        CRM_DB: database,
        VERCEL: "0",
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: email,
        ADMIN_PASSWORD: password,
        PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exited;
      }
      await rm(folder, { recursive: true, force: true });
    });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("fixture startup timeout")),
        15000,
      );
      lines.on("line", (line) => {
        const match = line.match(
          /^Luminol Academy CRM: (http:\/\/127\.0\.0\.1:\d+)$/,
        );
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("fixture exited"));
      });
    });
    let cookie;
    async function request(path, body, key = randomUUID()) {
      const response = await fetch(origin + "/api" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/json",
                "idempotency-key": key,
              }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      return response;
    }
    const login = await request("/login", { email, password });
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie").split(";")[0];
    async function issue(path, body, property) {
      const key = randomUUID();
      const first = await request(path, body, key);
      assert.equal(first.status, 200, path);
      const credential = (await first.json())[property];
      assert.equal(typeof credential, "string", path);
      assert.ok(credential.length > 5);
      const replay = await request(path, body, key);
      const replayBody = await replay.json();
      const sqlite = new DatabaseSync(database, { readOnly: true });
      let cached;
      try {
        cached = sqlite
          .prepare("SELECT response FROM idempotency WHERE key=?")
          .get(key)?.response;
      } finally {
        sqlite.close();
      }
      assert.equal(typeof cached, "string");
      return {
        status: replay.status,
        noReplaySecret: !JSON.stringify(replayBody).includes(credential),
        noCachedSecret: !cached.includes(credential),
      };
    }
    const contactKey = randomUUID();
    const contactBody = {
      name: "Synthetic credential contact",
      email: "synthetic-contact@example.test",
      language: "English",
    };
    const contact = await request("/contacts", contactBody, contactKey);
    assert.equal(contact.status, 200);
    const contactId = (await contact.json()).id;
    const contactReplay = await request("/contacts", contactBody, contactKey);
    assert.equal(contactReplay.status, 200);
    assert.equal((await contactReplay.json()).id, contactId);
    const staff = await request("/users", {
      name: "Synthetic clinician",
      role: "instructor",
      email: "synthetic-clinician@example.test",
      password,
    });
    assert.equal(staff.status, 200);
    const staffId = (await staff.json()).id;
    const start = new Date(Date.now() + 2 * 86400000);
    start.setUTCHours(10, 0, 0, 0);
    const appt = await request("/appointments", {
      kind: "Consultation",
      title: "Synthetic",
      contact_id: contactId,
      staff_id: staffId,
      starts_at: start.toISOString(),
      ends_at: new Date(start.getTime() + 3600000).toISOString(),
      location: "Synthetic room",
      allow_overlap: true,
    });
    assert.equal(appt.status, 200);
    const results = [];
    for (const [path, body, field] of [
      ["/account/2fa/setup", {}, "secret"],
      ["/api-keys", { name: "Synthetic key" }, "key"],
      ["/me/calendar-feed", {}, "path"],
      [`/contacts/${contactId}/portal-link`, {}, "token"],
      [
        "/feedback",
        { contact_id: contactId, about: "Synthetic survey" },
        "token",
      ],
      [`/contacts/${contactId}/intake-link`, {}, "token"],
      [
        "/webhooks",
        { url: "http://127.0.0.1:1/synthetic", events: ["payment.received"] },
        "secret",
      ],
    ])
      results.push(await issue(path, body, field));
    const offKey = randomUUID();
    const off1 = await request("/me/calendar-feed", { off: true }, offKey);
    const off2 = await request("/me/calendar-feed", { off: true }, offKey);
    assert.equal(off1.status, 200);
    assert.equal(off2.status, 200);
    assert.deepEqual(
      results,
      Array.from({ length: 7 }, () => ({
        status: 409,
        noReplaySecret: true,
        noCachedSecret: true,
      })),
    );
  },
);
