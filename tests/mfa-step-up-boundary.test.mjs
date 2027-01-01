import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

// Only the pure authenticator function is imported into this test worker.
// Hosted mode avoids opening a local application database.
process.env.VERCEL = "1";
const { totp } = await import("../server/security.mjs");
async function fixture(t) {
  const password = randomBytes(24).toString("base64url");
  const email = "mfa-owner@example.test";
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
  async function request(
    path,
    body,
    cookie,
    method = body === undefined ? "GET" : "POST",
  ) {
    const response = await fetch(origin + "/api" + path, {
      method,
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
      status: response.status,
      data: await response.json(),
      cookie: response.headers.get("set-cookie")?.split(";")[0],
    };
  }
  async function login(address = email, code) {
    return request("/login", {
      email: address,
      password,
      ...(code ? { code } : {}),
    });
  }
  async function enroll(cookie) {
    const setup = await request("/account/2fa/setup", { password }, cookie);
    assert.equal(setup.status, 200);
    const secret = setup.data.secret;
    assert.equal(
      (
        await request(
          "/account/2fa/enable",
          { password, code: totp(secret) },
          cookie,
        )
      ).status,
      200,
    );
    return secret;
  }
  return { password, email, request, login, enroll };
}

test(
  "MFA setup and enable require password reauthentication and revoke other sessions",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const first = await f.login(),
      second = await f.login();
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const noBody = await f.request(
      "/account/2fa/setup",
      undefined,
      first.cookie,
      "POST",
    );
    assert.equal(noBody.status, 403);
    const noPassword = await f.request("/account/2fa/setup", {}, first.cookie);
    const setup = await f.request(
      "/account/2fa/setup",
      { password: f.password },
      first.cookie,
    );
    assert.equal(setup.status, 200);
    const secret = setup.data.secret;
    const noEnablePassword = await f.request(
      "/account/2fa/enable",
      { code: totp(secret) },
      first.cookie,
    );
    const enabled = await f.request(
      "/account/2fa/enable",
      { password: f.password, code: totp(secret) },
      first.cookie,
    );
    assert.ok([200, 400, 409].includes(enabled.status));
    const revoked = await f.request("/state", undefined, second.cookie);
    const keeper = await f.request("/state", undefined, first.cookie);
    assert.deepEqual(
      {
        setupWithoutPassword: noPassword.status,
        enableWithoutPassword: noEnablePassword.status,
        enabled: enabled.status,
        revoked: revoked.status,
        keeper: keeper.status,
      },
      {
        setupWithoutPassword: 403,
        enableWithoutPassword: 403,
        enabled: 200,
        revoked: 401,
        keeper: 200,
      },
    );
  },
);

test(
  "MFA disable requires password and current authenticator; admin cannot reset own MFA",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const first = await f.login();
    const secret = await f.enroll(first.cookie);
    const other = await f.login(f.email, totp(secret));
    assert.equal(other.status, 200);
    const noCode = await f.request(
      "/account/2fa/disable",
      { password: f.password },
      first.cookie,
    );
    // Re-enable on vulnerable baseline so the independent self-reset assertion is meaningful.
    if (noCode.status === 200) {
      await f.enroll(first.cookie);
    }
    const afterNoCode = await f.request("/state", undefined, other.cookie);
    const selfReset = await f.request(
      "/users/1/2fa/reset",
      { password: f.password, code: totp(secret) },
      first.cookie,
    );
    const current = await f.request("/state", undefined, first.cookie);
    assert.deepEqual(
      {
        withoutCode: noCode.status,
        otherBeforeAuthorized: afterNoCode.status,
        selfReset: selfReset.status,
        enabled: !!current.data.users.find((u) => u.id === 1).totp_enabled,
      },
      {
        withoutCode: 403,
        otherBeforeAuthorized: 200,
        selfReset: 403,
        enabled: true,
      },
    );
    assert.equal(
      (
        await f.request(
          "/account/2fa/disable",
          { password: f.password, code: totp(secret) },
          first.cookie,
        )
      ).status,
      200,
    );
    assert.equal(
      (await f.request("/state", undefined, other.cookie)).status,
      401,
    );
    assert.equal(
      (await f.request("/state", undefined, first.cookie)).status,
      200,
    );
    assert.equal((await f.login()).status, 200);
  },
);

test(
  "administrator recovery for another account requires step-up and revokes its sessions",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const actor = await f.login();
    const actorSecret = await f.enroll(actor.cookie);
    const staffEmail = "mfa-staff@example.test";
    const made = await f.request(
      "/users",
      {
        name: "Synthetic staff",
        role: "instructor",
        email: staffEmail,
        password: f.password,
      },
      actor.cookie,
    );
    assert.equal(made.status, 200);
    const staff = await f.login(staffEmail);
    const staffSecret = await f.enroll(staff.cookie);
    const extra = await f.login(staffEmail, totp(staffSecret));
    assert.equal(extra.status, 200);
    const path = `/users/${made.data.id}/2fa/reset`;
    const noPassword = await f.request(
      path,
      { code: totp(actorSecret) },
      actor.cookie,
    );
    const noCode = await f.request(
      path,
      { password: f.password },
      actor.cookie,
    );
    const reset = await f.request(
      path,
      { password: f.password, code: totp(actorSecret) },
      actor.cookie,
    );
    const old = await f.request("/state", undefined, staff.cookie);
    const oldExtra = await f.request("/state", undefined, extra.cookie);
    const fresh = await f.login(staffEmail);
    assert.deepEqual(
      {
        withoutPassword: noPassword.status,
        withoutCode: noCode.status,
        reset: reset.status,
        old: old.status,
        extra: oldExtra.status,
        recovered: fresh.status,
      },
      {
        withoutPassword: 403,
        withoutCode: 403,
        reset: 200,
        old: 401,
        extra: 401,
        recovered: 200,
      },
    );
  },
);

test(
  "MFA reauthentication failures share a bounded per-account quota across sessions",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const first = await f.login(),
      second = await f.login();
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const statuses = [];
    for (let i = 0; i < 13; i++)
      statuses.push(
        (
          await f.request(
            "/account/2fa/setup",
            { password: "synthetic incorrect password" },
            i % 2 ? first.cookie : second.cookie,
          )
        ).status,
      );
    assert.deepEqual(statuses, [...Array(12).fill(403), 429]);
    assert.equal(
      (await f.request("/state", undefined, first.cookie)).status,
      200,
    );
  },
);
