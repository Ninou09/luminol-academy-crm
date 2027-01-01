import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

test(
  "public form and bot rolling budgets survive a process restart and expire independently",
  { timeout: 60000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "crm-public-budget-"));
    const file = join(dir, "synthetic.sqlite");
    const password = randomBytes(24).toString("base64url"),
      email = "synthetic-budget-owner@example.test";
    let child, base, cookie;
    const stop = async () => {
      if (child && child.exitCode === null && child.signalCode === null) {
        const ended = once(child, "exit");
        child.kill("SIGTERM");
        await ended;
      }
    };
    t.after(async () => {
      await stop();
      rmSync(dir, { recursive: true, force: true });
    });
    async function start() {
      child = spawn(process.execPath, ["server/index.mjs"], {
        cwd: new URL("..", import.meta.url),
        env: {
          PATH: process.env.PATH || "",
          NODE_ENV: "test",
          VERCEL: "0",
          CRM_DB: file,
          SEED_SAMPLE_DATA: "0",
          ADMIN_EMAIL: email,
          ADMIN_PASSWORD: password,
          PORT: "0",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stderr.resume();
      const lines = createInterface({ input: child.stdout });
      base = await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(Error("Fixture startup timeout")),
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
          reject(Error("Fixture exited"));
        });
      });
      const login = await request("/login", { email, password }, false);
      assert.equal(login.status, 200);
      cookie = login.cookie;
    }
    async function request(path, body, staff = true, forwarded) {
      const res = await fetch(base + "/api" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(staff && cookie ? { cookie } : {}),
          ...(forwarded ? { "x-real-ip": forwarded } : {}),
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/json",
                "idempotency-key": randomUUID(),
              }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(6000),
      });
      return {
        status: res.status,
        json: await res.json(),
        cookie: res.headers.get("set-cookie")?.split(";")[0],
      };
    }
    await start();
    const form = await request("/forms", {
      title: "Synthetic rate budget",
      fields: [
        {
          key: "p",
          label: "Phone",
          map: "phone",
          type: "phone",
          required: true,
        },
      ],
    });
    assert.equal(form.status, 200);
    const formPath = "/public/forms/" + form.json.slug;
    const formAttempt = (forwarded) =>
      request(formPath, { answers: {}, elapsed_ms: 3000 }, false, forwarded);
    const botAttempt = (forwarded) =>
      request("/public/bot", { message: "" }, false, forwarded);
    for (let i = 0; i < 5; i++) assert.equal((await formAttempt()).status, 400);
    const blockedForm = await formAttempt();
    assert.deepEqual(blockedForm.json, { ok: true });
    for (let i = 0; i < 41; i++) assert.equal((await botAttempt()).status, 400);
    assert.equal((await botAttempt()).status, 429);
    await stop();
    await start();
    // Same actual loopback peer, new process and session.
    const afterRestart = await formAttempt();
    const afterBot = await botAttempt();
    assert.deepEqual(
      { form: afterRestart.json, bot: afterBot.status },
      { form: { ok: true }, bot: 429 },
    );
    // A client cannot invent new budgets by forwarding a different address.
    assert.deepEqual((await formAttempt("192.0.2.1")).json, { ok: true });
    assert.equal((await botAttempt("192.0.2.2")).status, 429);
    const db = new DatabaseSync(file);
    try {
      const rows = db
        .prepare(
          "SELECT scope,COUNT(*) n FROM public_peer_budget GROUP BY scope ORDER BY scope",
        )
        .all();
      assert.deepEqual(
        rows.map(({ scope, n }) => [scope, n]),
        [
          ["bot", 41],
          ["form", 5],
        ],
      );
      assert.equal(
        db
          .prepare(
            "SELECT COUNT(*) n FROM public_peer_budget WHERE length(peer_hash)<>64",
          )
          .get().n,
        0,
      );
      db.prepare(
        "UPDATE public_peer_budget SET attempted_at=? WHERE scope='form'",
      ).run(Date.now() - 600001);
    } finally {
      db.close();
    }
    assert.equal((await formAttempt()).status, 400);
    assert.equal((await botAttempt()).status, 429);
  },
);
