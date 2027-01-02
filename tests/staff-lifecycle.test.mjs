import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Only freshly generated synthetic staff and dry-run recovery mail.
// All data stays in a disposable local database.
test(
  "staff lifecycle invalidates prior sessions and recovery links",
  { timeout: 60000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "crm-staff-lifecycle-"));
    const database = join(directory, "fixture.sqlite");
    const password = randomBytes(24).toString("base64url");
    const nextPassword = randomBytes(24).toString("base64url");
    const adminEmail = "staff-owner@example.test";
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        VERCEL: "0",
        CRM_DB: database,
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: adminEmail,
        ADMIN_PASSWORD: password,
        PORT: "0",
        MAIL_DRY_RUN: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    child.stderr.resume();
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
      await rm(directory, { recursive: true, force: true });
    });
    const lines = createInterface({ input: child.stdout });
    const origin = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Fixture startup timeout")),
        15000,
      );
      lines.on("line", (line) => {
        const match = line.match(
          /^Luminol Academy CRM: (http:\/\/127\.0\.0\.1:\d+)$/,
        );
        if (match) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("exit", () => {
        clearTimeout(timeout);
        reject(new Error("Fixture exited before ready"));
      });
    });
    async function request(
      path,
      { body, method = body === undefined ? "GET" : "POST", cookie } = {},
    ) {
      const res = await fetch(origin + path, {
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
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      return {
        status: res.status,
        data: await res.json(),
        headers: res.headers,
      };
    }
    async function login(email, pass = password, expected = 200) {
      const result = await request("/api/login", {
        body: { email, password: pass },
      });
      assert.equal(result.status, expected);
      return expected === 200
        ? result.headers.get("set-cookie").split(";")[0]
        : null;
    }
    const admin = await login(adminEmail);
    async function write(path, body, method = "POST") {
      const result = await request(path, { body, method, cookie: admin });
      assert.equal(result.status, 200, path);
      return result.data;
    }
    async function staff(label) {
      const email = `staff-${label}@example.test`;
      const { id } = await write("/api/users", {
        name: `Synthetic ${label}`,
        email,
        role: "instructor",
        password,
      });
      return { id, email };
    }
    const authStatus = async (cookie) =>
      (await request("/api/state", { cookie })).status;
    async function recoveryLink(email) {
      const answer = await request("/api/password/forgot", { body: { email } });
      assert.equal(answer.status, 200);
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        const data = JSON.parse(
          db.prepare("SELECT value FROM meta WHERE key='last_mail'").get()
            .value,
        );
        assert.equal(data.to, email);
        const token = data.text.match(/\/reset\?token=([a-f0-9]{64})/)?.[1];
        assert.ok(token);
        return token;
      } finally {
        db.close();
      }
    }
    const reset = (token) =>
      request("/api/password/reset", {
        body: { token, password: nextPassword },
      });
    const active = (id, value) =>
      write(`/api/users/${id}`, { active: value }, "PATCH");
    function pendingRecoveryCount(id) {
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        return db
          .prepare(
            "SELECT COUNT(*) n FROM password_resets WHERE user_id=? AND used=0",
          )
          .get(id).n;
      } finally {
        db.close();
      }
    }

    const member = await staff("one");
    const session1 = await login(member.email),
      session2 = await login(member.email);
    const oldLink = await recoveryLink(member.email),
      secondLink = await recoveryLink(member.email);
    assert.notEqual(oldLink, secondLink);
    assert.equal(pendingRecoveryCount(member.id), 2);
    assert.equal(await authStatus(session1), 200);
    assert.equal(await authStatus(session2), 200);

    await active(member.id, false);
    assert.equal(await authStatus(session1), 401);
    assert.equal(await authStatus(session2), 401);
    await login(member.email, password, 401);
    assert.equal((await reset(oldLink)).status, 400);
    assert.equal(pendingRecoveryCount(member.id), 0);

    await active(member.id, true);
    assert.equal(await authStatus(session1), 401);
    assert.equal(await authStatus(session2), 401);
    assert.equal((await reset(secondLink)).status, 400);
    const freshSession = await login(member.email);
    const freshLink = await recoveryLink(member.email);
    assert.equal((await reset(freshLink)).status, 200);
    assert.equal(await authStatus(freshSession), 401);
    assert.equal((await reset(freshLink)).status, 400);
    await login(member.email, password, 401);
    const authenticated = await login(member.email, nextPassword);
    assert.equal(await authStatus(authenticated), 200);

    // Simulate older database state in the disposable fixture: a disabled
    // account can contain previously issued artifacts. Reactivation must
    // never turn that pre-existing state into new access.
    await active(member.id, false);
    const retiredLink = randomBytes(32).toString("hex");
    const retiredSession = randomBytes(32).toString("hex");
    const hash = (value) => createHash("sha256").update(value).digest("hex");
    const db = new DatabaseSync(database);
    try {
      db.exec("PRAGMA foreign_keys=ON");
      db.prepare(
        "INSERT INTO password_resets(token_hash,user_id,expires,used) VALUES(?,?,?,0)",
      ).run(hash(retiredLink), member.id, Date.now() + 600000);
      db.prepare(
        "INSERT INTO auth_sessions(token,user_id,expires) VALUES(?,?,?)",
      ).run(hash(retiredSession), member.id, Date.now() + 600000);
    } finally {
      db.close();
    }
    const retiredCookie = "luminol_session=" + retiredSession;
    assert.equal(await authStatus(retiredCookie), 401);
    assert.equal((await reset(retiredLink)).status, 400);
    await active(member.id, true);
    assert.equal(await authStatus(retiredCookie), 401);
    assert.equal((await reset(retiredLink)).status, 400);
    assert.equal(pendingRecoveryCount(member.id), 0);
    assert.equal(
      await authStatus(await login(member.email, nextPassword)),
      200,
    );

    const removed = await staff("removed");
    const removedSession = await login(removed.email);
    const removedLink = await recoveryLink(removed.email);
    const removal = await write(`/api/users/${removed.id}`, {}, "DELETE");
    assert.ok(removal.ok && (removal.deleted || removal.deactivated));
    assert.equal(await authStatus(removedSession), 401);
    assert.equal((await reset(removedLink)).status, 400);
    assert.equal(pendingRecoveryCount(removed.id), 0);
    await login(removed.email, password, 401);
    if (removal.deactivated) {
      await active(removed.id, true);
      assert.equal(await authStatus(removedSession), 401);
      assert.equal((await reset(removedLink)).status, 400);
    }

    // Existing role-change session behavior and unrelated owner access remain.
    const roleStaff = await staff("role-change");
    const previousRoleSession = await login(roleStaff.email);
    await write(
      `/api/users/${roleStaff.id}/role`,
      { role: "admissions" },
      "PATCH",
    );
    assert.equal(await authStatus(previousRoleSession), 401);
    const updatedRole = await request("/api/state", {
      cookie: await login(roleStaff.email),
    });
    assert.equal(updatedRole.status, 200);
    assert.equal(updatedRole.data.user.role, "admissions");
    assert.equal(await authStatus(admin), 200);

    // Credential-changing actions invalidate links issued to the old identity.
    // These are independent synthetic accounts, not production users.
    const expected = [];
    const collect = async (label, condition) =>
      expected.push([label, condition]);
    const resetByAdmin = await staff("admin-password");
    const adminPasswordLink = await recoveryLink(resetByAdmin.email);
    const adminPasswordSession = await login(resetByAdmin.email);
    await write(`/api/users/${resetByAdmin.id}/password`, {
      password: nextPassword,
    });
    await collect(
      "admin password revokes sessions",
      (await authStatus(adminPasswordSession)) === 401,
    );
    await collect(
      "admin password revokes recovery",
      pendingRecoveryCount(resetByAdmin.id) === 0,
    );
    await collect(
      "admin password rejects old link",
      (await reset(adminPasswordLink)).status === 400,
    );

    const resetByEmail = await staff("admin-email");
    const adminEmailLink = await recoveryLink(resetByEmail.email);
    const adminEmailSession = await login(resetByEmail.email);
    await write(
      `/api/users/${resetByEmail.id}`,
      { email: "changed-admin@example.test" },
      "PATCH",
    );
    await collect(
      "admin email revokes sessions",
      (await authStatus(adminEmailSession)) === 401,
    );
    await collect(
      "admin email revokes recovery",
      pendingRecoveryCount(resetByEmail.id) === 0,
    );
    await collect(
      "admin email rejects old link",
      (await reset(adminEmailLink)).status === 400,
    );

    const selfChange = await staff("self-change");
    const oldSelfLink = await recoveryLink(selfChange.email);
    const currentSelfSession = await login(selfChange.email);
    const otherSelfSession = await login(selfChange.email);
    const selfUpdate = await request("/api/account", {
      method: "PATCH",
      cookie: currentSelfSession,
      body: {
        current_password: password,
        new_password: nextPassword,
        email: "changed-self@example.test",
      },
    });
    assert.equal(selfUpdate.status, 200);
    await collect(
      "self credentials retain current session",
      (await authStatus(currentSelfSession)) === 200,
    );
    await collect(
      "self credentials revoke other sessions",
      (await authStatus(otherSelfSession)) === 401,
    );
    await collect(
      "self credentials revoke recovery",
      pendingRecoveryCount(selfChange.id) === 0,
    );
    await collect(
      "self credentials reject old link",
      (await reset(oldSelfLink)).status === 400,
    );

    const roleChange = await staff("role-recovery");
    const roleLink = await recoveryLink(roleChange.email);
    await write(
      `/api/users/${roleChange.id}/role`,
      { role: "admissions" },
      "PATCH",
    );
    await collect(
      "role change revokes recovery",
      pendingRecoveryCount(roleChange.id) === 0,
    );
    await collect(
      "role change rejects old link",
      (await reset(roleLink)).status === 400,
    );
    assert.deepEqual(
      expected.filter(([, ok]) => !ok).map(([label]) => label),
      [],
    );
  },
);
