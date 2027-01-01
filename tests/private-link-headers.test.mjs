import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

// Deliberately nonexistent tokens and no real customer, account or credential.
const paths = [
  "/reset?token=synthetic-nonexistent",
  "/reset/",
  "/reset-extra?token=synthetic-nonexistent",
  "/portal/synthetic-nonexistent",
  "/portal/",
  "/verify/synthetic-nonexistent",
  "/feedback/synthetic-nonexistent",
  "/intake/synthetic-nonexistent",
  "/paid?receipt=synthetic-nonexistent",
  "/paid/",
  "/api/portal/synthetic-nonexistent",
  "/api/public/certificate/synthetic-nonexistent",
  "/api/public/feedback/synthetic-nonexistent",
  "/api/public/intake/synthetic-nonexistent",
  "/api/password/unknown",
];
const publicPaths = [
  "/",
  "/book",
  "/chat",
  "/f/synthetic-public-form",
  "/favicon.png",
];
const controlled = {
  "referrer-policy": "no-referrer",
  "cache-control": "private, no-store",
  "x-robots-tag": "noindex, nofollow",
};

test(
  "private link HTML and API responses suppress referrers, caching and indexing",
  { timeout: 30000 },
  async (t) => {
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        CRM_DB: ":memory:",
        VERCEL: "0",
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: "private-link@example.test",
        ADMIN_PASSWORD: randomBytes(24).toString("base64url"),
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
    const results = [];
    for (const path of paths) {
      const res = await fetch(origin + path, {
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });
      await res.arrayBuffer();
      for (const [key, value] of Object.entries(controlled))
        if (res.headers.get(key) !== value)
          results.push(
            `${path.split("?")[0]} ${key}: expected ${value}, got ${res.headers.get(key)}`,
          );
      assert.ok(res.status < 500, `unexpected server error on synthetic route`);
    }
    for (const path of publicPaths) {
      const res = await fetch(origin + path, {
        signal: AbortSignal.timeout(10000),
      });
      await res.arrayBuffer();
      assert.equal(res.headers.get("referrer-policy"), "same-origin");
      assert.equal(res.headers.get("x-robots-tag"), null);
      assert.notEqual(res.headers.get("cache-control"), "private, no-store");
    }
    assert.deepEqual(
      results,
      [],
      "private routes must have all three response protections",
    );
  },
);

test("Vercel static routing config covers private URLs and keeps public asset behavior", async () => {
  const config = JSON.parse(
    await readFile(new URL("../vercel.json", import.meta.url), "utf8"),
  );
  const rules = config.headers.filter((rule) =>
    rule.headers.some(
      (h) =>
        h.key.toLowerCase() === "x-robots-tag" &&
        h.value === controlled["x-robots-tag"],
    ),
  );
  for (const path of paths) {
    const name = new URL(path, "https://example.test").pathname;
    const matching = rules.filter((rule) =>
      new RegExp(`^${rule.source}$`).test(name),
    );
    assert.ok(matching.length, `missing Vercel private-link rule for ${name}`);
    for (const [key, value] of Object.entries(controlled))
      assert.ok(
        matching.some((rule) =>
          rule.headers.some(
            (h) => h.key.toLowerCase() === key && h.value === value,
          ),
        ),
        `${name} ${key}`,
      );
  }
  for (const path of publicPaths)
    assert.ok(
      rules.every((rule) => !new RegExp(`^${rule.source}$`).test(path)),
      `public path must not use private token rules: ${path}`,
    );
  assert.equal(config.git.deploymentEnabled, false);
});
