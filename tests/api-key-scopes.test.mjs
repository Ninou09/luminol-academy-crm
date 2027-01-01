import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

async function fixture(t) {
  const email = "synthetic-intake-owner@example.test",
    password = randomBytes(24).toString("base64url");
  const folder = mkdtempSync(join(tmpdir(), "crm-api-scope-"));
  const dbPath = join(folder, "synthetic.sqlite");
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      PATH: process.env.PATH || "",
      NODE_ENV: "test",
      CRM_DB: dbPath,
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
    rmSync(folder, { recursive: true, force: true });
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

  const issue = (body) => request("/api-keys", body);
  const api = (key, path, body) =>
    request("/v1/" + path, body, { Authorization: `Bearer ${key}` });
  const seed = (scopes) => {
    const raw = "lum_" + randomBytes(24).toString("base64url");
    const db = new DatabaseSync(dbPath);
    try {
      const hash = createHash("sha256").update(raw).digest("hex");
      db.prepare(
        "INSERT INTO api_keys (name,prefix,key_hash,created_at,scopes) VALUES (?,?,?,?,?)",
      ).run(
        "Synthetic persisted key",
        raw.slice(0, 10),
        hash,
        new Date().toISOString(),
        scopes,
      );
    } finally {
      db.close();
    }
    return raw;
  };
  return {
    issue,
    api,
    seed,
    state: () => request("/state"),
    revoke: (id) => request(`/api-keys/${id}/revoke`, {}),
  };
}
const enquiry = {
  name: "Synthetic Visitor",
  email: "synthetic@example.test",
  consent: true,
};
test(
  "new API keys have only their explicitly selected operations",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const r = await f.issue({
      name: "Intake only",
      scopes: ["inquiries:create"],
    });
    assert.equal(r.status, 200);
    assert.match(r.data.key, /^lum_/);
    for (const path of ["contacts", "inquiries", "appointments", "payments"]) {
      const denied = await f.api(r.data.key, path);
      assert.equal(denied.status, 403, path);
      assert.equal(denied.data.data, undefined);
    }
    assert.equal((await f.api(r.data.key, "inquiries", enquiry)).status, 201);
    const listed = (await f.state()).data.apiKeys.find(
      (k) => k.id === r.data.id,
    );
    assert.deepEqual(listed.scopes, ["inquiries:create"]);
    assert.equal(listed.key_hash, undefined);
    assert.equal(listed.key, undefined);
    assert.equal((await f.revoke(r.data.id)).status, 200);
    assert.equal((await f.api(r.data.key, "inquiries", enquiry)).status, 401);
  },
);
test(
  "scope selection is mandatory and unknown or duplicate operations fail closed",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    for (const scopes of [
      undefined,
      null,
      [],
      "*",
      ["*"],
      ["payments:write"],
      ["contacts:read", "contacts:read"],
    ]) {
      const invalid = await f.issue({ name: "Invalid selection", scopes });
      assert.equal(invalid.status, 400, JSON.stringify(scopes));
      assert.equal(invalid.data.key, undefined);
    }
    const r = await f.issue({
      name: "Read-only",
      scopes: ["inquiries:read", "appointments:read"],
    });
    assert.equal(r.status, 200);
    assert.equal((await f.api(r.data.key, "inquiries")).status, 200);
    assert.equal((await f.api(r.data.key, "appointments")).status, 200);
    assert.equal((await f.api(r.data.key, "contacts")).status, 403);
    const before = (await f.state()).data.opportunities.length;
    assert.equal((await f.api(r.data.key, "inquiries", enquiry)).status, 403);
    assert.equal((await f.state()).data.opportunities.length, before);
  },
);
test(
  "legacy keys retain existing authority for planned rotation; malformed stored scopes deny access",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const old = f.seed(null);
    for (const path of ["contacts", "inquiries", "appointments", "payments"])
      assert.equal((await f.api(old, path)).status, 200);
    const legacy = (await f.state()).data.apiKeys.find(
      (k) => k.prefix === old.slice(0, 10),
    );
    assert.equal(legacy.scopes, null);
    for (const corrupt of [
      "garbage",
      "[]",
      '["*"]',
      '["contacts:read","unexpected"]',
    ]) {
      const key = f.seed(corrupt);
      assert.equal((await f.api(key, "contacts")).status, 403);
      assert.equal((await f.api(key, "inquiries", enquiry)).status, 403);
    }
  },
);

test("scope migration preserves an existing key and its revocation state", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE api_keys (id INTEGER PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)",
    );
    db.prepare("INSERT INTO api_keys VALUES (?,?,?,?,?,?,?)").run(
      1,
      "Synthetic existing key",
      "lum_demo",
      "synthetic-hash",
      "2026-01-01",
      "2026-02-01",
      "2026-03-01",
    );
    db.exec(
      readFileSync(
        new URL(
          "../server/migrations/027_integration_key_scopes.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const after = db.prepare("SELECT * FROM api_keys WHERE id=1").get();
    assert.equal(after.key_hash, "synthetic-hash");
    assert.equal(after.last_used_at, "2026-02-01");
    assert.equal(after.revoked_at, "2026-03-01");
    assert.equal(after.scopes, null);
  } finally {
    db.close();
  }
});
