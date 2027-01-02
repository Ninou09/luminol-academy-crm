import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Only freshly generated synthetic staff and dry-run recovery mail.
// All data stays in a disposable local database.
test(
  "staff compensation data follows financial scope",
  { timeout: 60000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "crm-payroll-privacy-"));
    const database = join(directory, "fixture.sqlite");
    const password = randomBytes(24).toString("base64url");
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

    async function staff(label, role) {
      const email = `payroll-${label}@example.test`;
      const { id } = await write("/api/users", {
        name: `Synthetic ${label}`,
        email,
        role,
        password,
      });
      return { id, email };
    }
    const specialist = await staff("specialist", "instructor");
    const receptionist = await staff("reception", "admissions");
    const manager = await staff("manager", "manager");
    const rate = 123456;
    await write(
      `/api/users/${specialist.id}/pay`,
      { pay_mode: "hour", pay_rate: rate },
      "PATCH",
    );
    const snapshot = async (cookie) =>
      (await request("/api/state", { cookie })).data;
    const profile = (state, id) => state.users.find((u) => u.id === id);
    const receptionCookie = await login(receptionist.email);
    const managerCookie = await login(manager.email);
    const specialistCookie = await login(specialist.email);
    const results = [];
    function check(label, actual, expected) {
      results.push([label, actual === expected]);
    }
    check(
      "owner retains private pay rate",
      profile(await snapshot(admin), specialist.id).pay_rate,
      rate,
    );
    check(
      "manager finance retains pay rate",
      profile(await snapshot(managerCookie), specialist.id).pay_rate,
      rate,
    );
    check(
      "reception cannot see pay rate",
      profile(await snapshot(receptionCookie), specialist.id).pay_rate,
      0,
    );
    check(
      "reception cannot see pay mode",
      profile(await snapshot(receptionCookie), specialist.id).pay_mode,
      "none",
    );
    const own = await snapshot(specialistCookie);
    check(
      "teacher retains own pay rate",
      profile(own, specialist.id).pay_rate,
      rate,
    );
    check("teacher only receives own staff row", own.users.length, 1);
    await write(
      `/api/users/${manager.id}/access`,
      { rights: { finance: false } },
      "PATCH",
    );
    check(
      "finance denial removes another pay rate",
      profile(await snapshot(managerCookie), specialist.id).pay_rate,
      0,
    );
    check(
      "finance denial removes another pay mode",
      profile(await snapshot(managerCookie), specialist.id).pay_mode,
      "none",
    );
    assert.deepEqual(
      results.filter(([, ok]) => !ok).map(([label]) => label),
      [],
    );
  },
);
