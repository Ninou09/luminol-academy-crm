import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Pure authenticator helper; never initialize a local application database.
process.env.VERCEL = "1";
const { totp } = await import("../server/security.mjs");
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "crm-login-budget-"));
  const file = join(dir, "fixture.sqlite");
  const email = "budget-owner@example.test";
  const password = randomBytes(24).toString("base64url");
  let child, origin;
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  async function start() {
    child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        CRM_DB: file,
        VERCEL: "0",
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: email,
        ADMIN_PASSWORD: password,
        PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let diagnostic = "";
    child.stderr.on("data", (chunk) => {
      diagnostic = (diagnostic + chunk).slice(-2000);
    });
    const lines = createInterface({ input: child.stdout });
    origin = await new Promise((resolve, reject) => {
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
        reject(new Error(`fixture exited: ${diagnostic}`));
      });
    });
  }
  await start();
  async function request(path, body, cookie) {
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
  const login = (address, value = password, code) =>
    request("/login", {
      email: address,
      password: value,
      ...(code ? { code } : {}),
    });
  const access = (fn) => {
    const db = new DatabaseSync(file);
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  return { file, email, password, request, login, access, stop, start };
}

test(
  "account budget survives unrelated successful logins, normalization and restart",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const owner = await f.login(f.email);
    assert.equal(owner.status, 200);
    const other = "budget-other@example.test";
    assert.equal(
      (
        await f.request(
          "/users",
          {
            name: "Synthetic budget other",
            role: "instructor",
            email: other,
            password: f.password,
          },
          owner.cookie,
        )
      ).status,
      200,
    );
    for (let i = 0; i < 20; i++) {
      const alias = i % 2 ? `  ${f.email.toUpperCase()}  ` : f.email;
      assert.equal(
        (await f.login(alias, "incorrect synthetic password")).status,
        401,
      );
      if (i === 9 || i === 19) assert.equal((await f.login(other)).status, 200);
    }
    assert.equal(
      (await f.login(f.email)).status,
      429,
      "a successful login on another account cannot reset this budget",
    );
    const budget = f.access((db) =>
      db
        .prepare(
          "SELECT account_hash,attempts,window_start FROM staff_login_budget",
        )
        .get(),
    );
    assert.match(budget.account_hash, /^[0-9a-f]{64}$/);
    assert.equal(budget.attempts, 21);
    assert.equal((await f.login(f.email)).status, 429);
    const afterBlock = f.access((db) =>
      db
        .prepare(
          "SELECT account_hash,attempts,window_start FROM staff_login_budget",
        )
        .get(),
    );
    assert.deepEqual(
      afterBlock,
      budget,
      "blocked requests do not extend the budget",
    );
    await f.stop();
    await f.start();
    assert.equal(
      (await f.login(f.email)).status,
      429,
      "budget survives restart",
    );
    f.access((db) =>
      db
        .prepare("UPDATE staff_login_budget SET window_start=?")
        .run(Date.now() - 600001),
    );
    assert.equal(
      (await f.login(f.email)).status,
      200,
      "expired budget permits valid login",
    );
    assert.equal(
      f.access(
        (db) => db.prepare("SELECT COUNT(*) n FROM staff_login_budget").get().n,
      ),
      0,
    );
  },
);

test(
  "unknown and known addresses both have an account budget; complete success resets only that account",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const unknown = "missing-synthetic@example.test";
    for (let i = 0; i < 20; i++) {
      const r = await f.login(unknown, "wrong synthetic password");
      assert.equal(r.status, 401);
    }
    const unknownLimited = await f.login(unknown, "wrong synthetic password");
    assert.equal(unknownLimited.status, 429);
    assert.equal(
      (await f.login(f.email, "wrong synthetic password")).status,
      401,
    );
    assert.equal((await f.login(f.email)).status, 200);
    assert.equal(
      (await f.login(unknown, "wrong synthetic password")).status,
      429,
    );
    assert.equal(
      f.access(
        (db) => db.prepare("SELECT COUNT(*) n FROM staff_login_budget").get().n,
      ),
      1,
    );
  },
);

test(
  "MFA challenges and incorrect codes consume the same account budget",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const owner = await f.login(f.email);
    assert.equal(owner.status, 200);
    const setup = await f.request(
      "/account/2fa/setup",
      { password: f.password },
      owner.cookie,
    );
    assert.equal(setup.status, 200);
    const secret = setup.data.secret;
    assert.equal(
      (
        await f.request(
          "/account/2fa/enable",
          { password: f.password, code: totp(secret) },
          owner.cookie,
        )
      ).status,
      200,
    );
    const step = Math.floor(Date.now() / 30000),
      accepted = new Set([-2, -1, 0, 1, 2].map((d) => totp(secret, step + d)));
    const wrong = [
      "000000",
      "000001",
      "000002",
      "000003",
      "000004",
      "000005",
    ].find((code) => !accepted.has(code));
    for (let i = 0; i < 20; i++) {
      const r = await f.login(f.email, f.password, i % 2 ? wrong : undefined);
      assert.equal(r.status, 401);
      assert.equal(r.data.need_code, true);
    }
    assert.equal(
      (await f.login(f.email, f.password, totp(secret))).status,
      429,
    );
    assert.equal(
      f.access(
        (db) =>
          db
            .prepare("SELECT COUNT(*) n FROM login_events WHERE success=0")
            .get().n,
      ),
      10,
      "incorrect codes are logged; initial challenges are not failures",
    );
    f.access((db) =>
      db
        .prepare("UPDATE staff_login_budget SET window_start=?")
        .run(Date.now() - 600001),
    );
    assert.equal(
      (await f.login(f.email, f.password, totp(secret))).status,
      200,
    );
  },
);

test(
  "failed sign-ins respect the existing 2000-event journal bound",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    f.access((db) => {
      db.exec("BEGIN");
      const put = db.prepare(
        "INSERT INTO login_events(email,success,device,created_at) VALUES (?,0,'synthetic',?)",
      );
      for (let i = 0; i < 2000; i++)
        put.run(`synthetic-${i}@example.test`, new Date().toISOString());
      db.exec("COMMIT");
    });
    assert.equal(
      (await f.login(f.email, "incorrect synthetic password")).status,
      401,
    );
    assert.equal(
      f.access(
        (db) => db.prepare("SELECT COUNT(*) n FROM login_events").get().n,
      ),
      2000,
    );
  },
);
