import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

// Independent in-memory CRM with fictional people, courses and credentials.
// It never reads an existing workspace or inherits integration configuration.
test(
  "backdated payment receipt numbering follows the stored year",
  { timeout: 60000 },
  async (t) => {
    const password = randomBytes(24).toString("base64url");
    const ownerEmail = "receipt-year-owner@example.test";
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        CRM_DB: ":memory:",
        VERCEL: "0",
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: ownerEmail,
        ADMIN_PASSWORD: password,
        PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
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
    });
    child.stderr.resume();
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
    async function login(email) {
      const result = await request("/api/login", { body: { email, password } });
      assert.equal(result.status, 200);
      return result.headers.get("set-cookie").split(";")[0];
    }
    const admin = await login(ownerEmail);
    async function write(path, body, cookie = admin, method = "POST") {
      const result = await request(path, { body, cookie, method });
      assert.equal(result.status, 200, path);
      return result.data;
    }
    async function state(cookie) {
      const result = await request("/api/state", { cookie });
      assert.equal(result.status, 200);
      return result.data;
    }
    const { id: person } = await write("/api/contacts", {
      name: "Synthetic learner",
      email: "receipt-year-learner@example.test",
      phone: "",
      language: "English",
      consent: false,
    });
    const { id: charge } = await write("/api/charges", {
      contact_id: person,
      label: "Synthetic tuition",
      amount: 1000,
      currency: "DZD",
      due_date: new Date().toISOString().slice(0, 10),
    });
    const activeYear = new Date().getUTCFullYear();
    const historicalYear = String(activeYear - 1);
    const pay = async (paid_on) =>
      await write("/api/payments", {
        charge_id: charge,
        amount: 100,
        method: "Cash",
        ...(paid_on ? { paid_on } : {}),
      });
    const current1 = await pay();
    const historical1 = await pay(`${historicalYear}-01-01`);
    const historical2 = await pay(`${historicalYear}-01-02`);
    const current2 = await pay();
    const s = await state(admin);
    const receipt = (id) => s.payments.find((p) => p.id === id);
    const rows = [
      receipt(historical1.id),
      receipt(historical2.id),
      receipt(current1.id),
      receipt(current2.id),
    ];
    assert.deepEqual(
      rows.map((p) => p.created_at.slice(0, 4)),
      [historicalYear, historicalYear, String(activeYear), String(activeYear)],
    );
    assert.deepEqual(
      rows.map((p) => p.receipt_no),
      [1, 2, 1, 2],
    );
    const perYear = new Set(
      s.payments.map((p) => p.created_at.slice(0, 4) + ":" + p.receipt_no),
    );
    assert.equal(perYear.size, s.payments.length);
  },
);
