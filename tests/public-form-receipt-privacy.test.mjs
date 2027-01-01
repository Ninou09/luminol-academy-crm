import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

async function fixture(t) {
  const email = "synthetic-intake-owner@example.test",
    password = randomBytes(24).toString("base64url");
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      PATH: process.env.PATH || "",
      NODE_ENV: "test",
      CRM_DB: ":memory:",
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
  });
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("fixture startup timeout")),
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
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("fixture exited"));
    });
  });
  let cookie;
  async function request(
    path,
    body,
    header = {},
    method = "POST",
    staff = true,
  ) {
    const res = await fetch(origin + "/api" + path, {
      method: body === undefined ? "GET" : method,
      headers: {
        ...(staff && cookie ? { cookie } : {}),
        ...(body === undefined
          ? {}
          : {
              "content-type": "application/json",
              "idempotency-key": randomUUID(),
            }),
        ...header,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    return {
      status: res.status,
      data: await res.json(),
      cookie: res.headers.get("set-cookie")?.split(";")[0],
    };
  }
  const login = await request("/login", { email, password });
  assert.equal(login.status, 200);
  cookie = login.cookie;

  const state = () => request("/state");
  const contact = (name, email, phone) =>
    request("/contacts", { name, email, phone, consent: true });
  const form = () =>
    request("/forms", {
      title: "Synthetic private receipt form",
      consent_text: "Reply only",
      fields: [
        { key: "n", label: "Name", map: "name", type: "text", required: true },
        {
          key: "p",
          label: "Phone",
          map: "phone",
          type: "phone",
          required: true,
        },
        { key: "e", label: "Email", map: "email", type: "email" },
      ],
    });
  const send = (slug, answers, extra = {}) =>
    request(
      "/public/forms/" + slug,
      {
        answers,
        elapsed_ms: 9000,
        consent: true,
        ...extra,
      },
      {},
      "POST",
      false,
    );
  return { state, contact, form, send };
}
test(
  "public form success confirms persistence without disclosing internal contact or opportunity IDs",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const c = await f.contact(
      "Synthetic Existing",
      "synthetic-existing@example.test",
      "0555123001",
    );
    assert.equal(c.status, 200);
    const form = await f.form();
    assert.equal(form.status, 200);
    const existing = {
      n: "Synthetic Existing",
      p: "0555123001",
      e: "synthetic-existing@example.test",
    };
    const fresh = {
      n: "Synthetic New",
      p: "0555123002",
      e: "synthetic-new@example.test",
    };
    const before = (await f.state()).data;
    for (const info of [existing, fresh]) {
      const response = await f.send(form.data.slug, info);
      assert.equal(response.status, 200);
      assert.deepEqual(response.data, { ok: true, saved: true });
    }
    const after = (await f.state()).data;
    assert.equal(after.opportunities.length, before.opportunities.length + 2);
    assert.ok(after.contacts.some((c) => c.email === fresh.e));
    for (const extra of [{ website: "robot" }, { elapsed_ms: 100 }]) {
      const ignored = await f.send(form.data.slug, fresh, extra);
      assert.deepEqual(ignored.data, { ok: true });
    }
    assert.equal(
      (await f.state()).data.opportunities.length,
      after.opportunities.length,
    );
  },
);
