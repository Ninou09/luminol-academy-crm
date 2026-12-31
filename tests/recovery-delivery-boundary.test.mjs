import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

for (const [label, config, providerFails = false] of [
  [
    "missing delivery configuration",
    {
      NODE_ENV: "production",
      PUBLIC_URL: "https://crm.synthetic.example.test",
    },
  ],
  [
    "production dry-run cannot capture recovery credentials",
    {
      NODE_ENV: "production",
      MAIL_DRY_RUN: "1",
      PUBLIC_URL: "https://crm.synthetic.example.test",
    },
  ],
  [
    "invalid configured recovery origin",
    {
      NODE_ENV: "test",
      MAIL_DRY_RUN: "1",
      PUBLIC_URL: "http://untrusted.synthetic.example.test",
    },
  ],
  [
    "synthetic provider failure keeps account response neutral and revokes credential",
    {
      NODE_ENV: "production",
      PUBLIC_URL: "https://crm.synthetic.example.test",
      RESEND_API_KEY: "synthetic-not-an-actual-provider-key",
    },
    true,
  ],
]) {
  test(label, { timeout: 60000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "crm-recovery-delivery-"));
    const database = join(directory, "fixture.sqlite");
    const email = "recovery-fixture@example.test";
    // Inject only a disposable test double. No provider traffic can leave
    // this child; even the synthetic key has no real authorization.
    const providerStub = `globalThis.fetch = async (target) => {
      if (String(target) === "https://api.resend.com/emails")
        return new Response("synthetic delivery failure", { status: 503 });
      throw new Error("Unexpected external request in synthetic recovery fixture");
    };`;
    const args = providerFails
      ? [
          "--import",
          "data:text/javascript," + encodeURIComponent(providerStub),
          "server/index.mjs",
        ]
      : ["server/index.mjs"];
    const child = spawn(process.execPath, args, {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        VERCEL: "0",
        CRM_DB: database,
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: email,
        ADMIN_PASSWORD: randomBytes(24).toString("base64url"),
        PORT: "0",
        ...config,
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
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Fixture startup timeout")),
        20000,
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
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(Error("Fixture exited before ready"));
      });
    });
    async function forgot(email) {
      const response = await fetch(base + "/api/password/forgot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
        signal: AbortSignal.timeout(6000),
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    const unknown = await forgot("not-an-account@example.test");
    assert.deepEqual(await forgot(email), unknown);
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      assert.equal(
        db.prepare("SELECT COUNT(*) n FROM password_resets WHERE used=0").get()
          .n,
        0,
        "an undeliverable recovery must not mint a live credential",
      );
      assert.equal(
        db.prepare("SELECT COUNT(*) n FROM password_resets WHERE used=1").get()
          .n,
        providerFails ? 1 : 0,
        "an attempted but refused delivery retains a revoked quota record",
      );
      assert.equal(
        db.prepare("SELECT COUNT(*) n FROM meta WHERE key='last_mail'").get().n,
        0,
        "no plaintext recovery message in runtime storage",
      );
    } finally {
      db.close();
    }
  });
}
