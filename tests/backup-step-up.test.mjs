import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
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

  const backup = async (body, staff = true) => {
    const res = await fetch(origin + "/api/admin/backup", {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(staff ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  };
  const secret = "JBSWY3DPEHPK3PXP";
  const setMfa = () => {
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare(
        "UPDATE users SET totp_enabled=1,totp_secret=? WHERE email=?",
      ).run(secret, email);
    } finally {
      db.close();
    }
  };
  const expireBudget = () => {
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare("UPDATE backup_step_up_attempts SET window_start=?").run(
        Date.now() - 600001,
      );
    } finally {
      db.close();
    }
  };
  const code = () => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = "";
    for (const c of secret)
      bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
    const bytes = [];
    for (let i = 0; i + 8 <= bits.length; i += 8)
      bytes.push(parseInt(bits.slice(i, i + 8), 2));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
    const h = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
    const o = h[h.length - 1] & 15;
    return String(
      (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) %
        1000000,
    ).padStart(6, "0");
  };
  return { backup, password, setMfa, code, expireBudget };
}
test(
  "a session-only backup request cannot download a complete credential-bearing database",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    assert.equal((await f.backup(undefined, false)).status, 401);
    const old = await f.backup();
    assert.equal(old.status, 405);
    assert.equal(old.headers.get("allow"), "POST");
    for (const body of [{}, { password: "wrong" }]) {
      const denied = await f.backup(body);
      assert.equal(denied.status, 401);
      assert.notEqual(
        denied.data.subarray(0, 15).toString(),
        "SQLite format 3",
      );
    }
    const ok = await f.backup({ password: f.password });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.subarray(0, 15).toString(), "SQLite format 3");
    assert.match(ok.headers.get("cache-control"), /no-store/);
    assert.match(ok.headers.get("content-disposition"), /attachment/);
  },
);
test(
  "backup step-up requires enabled MFA and limits guesses",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    f.setMfa();
    assert.equal((await f.backup({ password: f.password })).status, 401);
    const good = f.code();
    const wrong = (Number(good) + 1).toString().padStart(6, "0");
    assert.equal(
      (await f.backup({ password: f.password, code: wrong })).status,
      401,
    );
    assert.equal(
      (await f.backup({ password: f.password, code: f.code() })).status,
      200,
    );
    for (let i = 0; i < 8; i++)
      assert.equal(
        (await f.backup({ password: "wrong", code: f.code() })).status,
        401,
      );
    assert.equal(
      (await f.backup({ password: f.password, code: f.code() })).status,
      429,
    );
    f.expireBudget();
    assert.equal(
      (await f.backup({ password: f.password, code: f.code() })).status,
      200,
    );
  },
);
