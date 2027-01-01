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
  let cookie, key;
  async function request(path, body, header = {}) {
    const res = await fetch(origin + "/api" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(cookie ? { cookie } : {}),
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
  const issued = await request("/api-keys", { name: "Synthetic intake" });
  assert.equal(issued.status, 200);
  key = issued.data.key;
  const intake = (body) =>
    request("/v1/inquiries", body, { Authorization: `Bearer ${key}` });
  return { intake, state: () => request("/state") };
}
const a = {
  name: "Synthetic A",
  email: "synthetic-a@example.test",
  phone: "+213555000111",
  consent: true,
};
const b = {
  name: "Synthetic B",
  email: "synthetic-b@example.test",
  phone: "+213555000222",
  consent: true,
};

test(
  "legacy integration intake must not link conflicting contact identities or disclose an existing contact ID",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const first = await f.intake(a),
      second = await f.intake(b);
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.notEqual(first.data.contact_id, second.data.contact_id);
    const prior = await f.state();
    const mixed = await f.intake({
      name: "Synthetic conflicting identity",
      email: a.email,
      phone: b.phone,
      consent: true,
    });
    assert.equal(mixed.status, 409);
    assert.equal(mixed.data.contact_id, undefined);
    assert.equal(mixed.data.inquiry_id, undefined);
    assert.ok(!JSON.stringify(mixed.data).includes(a.email));
    assert.ok(!JSON.stringify(mixed.data).includes(b.phone));
    const changed = await f.intake({
      name: "Synthetic unrelated",
      email: "synthetic-other@example.test",
      phone: a.phone,
    });
    assert.equal(changed.status, 409);
    assert.equal(changed.data.contact_id, undefined);
    const later = await f.state();
    assert.equal(
      later.data.opportunities.length,
      prior.data.opportunities.length,
    );
    assert.equal(later.data.contacts.length, prior.data.contacts.length);
    for (const invalid of [
      { ...a, email: "x".repeat(250) + "@example.test" },
      { ...a, phone: "+213letters" },
      { ...a, email: { value: a.email } },
    ]) {
      const rejected = await f.intake(invalid);
      assert.equal(rejected.status, 400);
      assert.equal(rejected.data.contact_id, undefined);
    }
    const exact = await f.intake(a);
    assert.equal(exact.status, 201);
    assert.equal(exact.data.contact_id, first.data.contact_id);
  },
);

test(
  "matching a local number presentation is distinct from matching an international suffix",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const first = await f.intake(a);
    assert.equal(first.status, 201);
    const abroad = await f.intake({
      name: "Synthetic other country",
      phone: "+995555000111",
      email: "synthetic-abroad@example.test",
    });
    assert.equal(abroad.status, 201);
    assert.notEqual(
      abroad.data.contact_id,
      first.data.contact_id,
      "a matching phone suffix is not identity",
    );
    const local = await f.intake({ ...a, phone: "(0555) 00-01-11" });
    assert.equal(local.status, 201);
    assert.equal(
      local.data.contact_id,
      first.data.contact_id,
      "explicit Algeria national/international equivalents may reuse the exact contact",
    );
  },
);
