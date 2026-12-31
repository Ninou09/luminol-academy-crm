import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const dir = mkdtempSync(join(tmpdir(), "crm-status-privacy-"));
const dbPath = join(dir, "test.sqlite");
let server,
  base,
  cookie,
  staffCookie,
  stderr = "";
const marker = "SYNTHETIC_PRIVATE_ERROR_MARKER";
const privateToken = "synthetic-private-intake-token-321";
const login = async (email) => {
  const res = await fetch(base + "/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "SyntheticAdminPassword!2026" }),
  });
  assert.equal(res.status, 200);
  return res.headers.get("set-cookie").split(";")[0];
};
before(async () => {
  server = spawn(process.execPath, ["server/index.mjs"], {
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      PORT: "0",
      CRM_DB: dbPath,
      ADMIN_PASSWORD: "SyntheticAdminPassword!2026",
      DEMO_PASSWORD: "SyntheticAdminPassword!2026",
      SEED_SAMPLE_DATA: "1",
      ANTHROPIC_API_KEY: "synthetic-config-marker-not-real",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  base = await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Synthetic CRM startup timed out")),
      20000,
    );
    server.once("exit", () => {
      clearTimeout(timeout);
      reject(new Error("Synthetic CRM stopped"));
    });
    server.stdout.on("data", (chunk) => {
      const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[0]);
      }
    });
  });
  cookie = await login("admin@luminol.demo");
  staffCookie = await login("amel@luminol.demo");
});
after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill();
    await new Promise((resolve) => server.once("exit", resolve));
  }
  rmSync(dir, { recursive: true, force: true });
});
const status = (auth = "") =>
  fetch(base + "/api/system/status", { headers: auth ? { cookie: auth } : {} });

test("system status is admin-only and does not imply live provider verification", async () => {
  assert.equal((await status()).status, 401);
  assert.equal((await status(staffCookie)).status, 403);
  const res = await status(cookie),
    data = await res.json();
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control"), /no-store/i);
  assert.equal(data.integrations.ai, true);
  assert.equal(data.integrationCheck, "configuration-only");
  assert.doesNotMatch(JSON.stringify(data), /synthetic-config-marker-not-real/);
});

test("legacy errors and a real synthetic failed token route do not expose private paths or raw errors", async () => {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare(
      "INSERT INTO error_log(path,message,created_at) VALUES (?,?,?)",
    ).run(
      "/api/portal/legacy-private-token",
      marker,
      "2026-01-01T00:00:00.000Z",
    );
    // Deliberately break only this temporary synthetic database dependency.
    db.exec(
      "ALTER TABLE intake_links RENAME TO synthetic_unavailable_intake_links",
    );
    const res = await fetch(base + "/api/public/intake/" + privateToken);
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.doesNotMatch(
      JSON.stringify(body),
      /intake_links|private-intake-token/,
    );
    const data = await (await status(cookie)).json();
    assert.ok(data.errors.length >= 2);
    assert.doesNotMatch(
      JSON.stringify(data.errors),
      /legacy-private-token|SYNTHETIC_PRIVATE_ERROR_MARKER|private-intake-token|no such table/,
    );
    const stored = db
      .prepare("SELECT * FROM error_log ORDER BY id DESC LIMIT 1")
      .get();
    assert.doesNotMatch(
      JSON.stringify(stored),
      /private-intake-token|no such table/,
    );
    const id = res.headers.get("x-request-id");
    assert.match(id || "", /^[0-9a-f-]{36}$/i);
    assert.ok(data.errors.some((row) => row.reference === id));
    assert.ok(data.errors.some((row) => row.reference === null));
    assert.doesNotMatch(stderr, /private-intake-token|no such table/);
    assert.match(stderr, new RegExp(id));
  } finally {
    db.close();
  }
});
