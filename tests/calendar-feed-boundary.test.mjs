import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

test(
  "calendar feed is private and safely serializes staff event fields",
  { timeout: 30000 },
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "crm-calendar-boundary-")),
      file = join(folder, "fixture.sqlite");
    const email = "synthetic-calendar@example.test",
      password = randomBytes(24).toString("base64url");
    const child = spawn(process.execPath, ["server/index.mjs"], {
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
    child.stderr.resume();
    try {
      const lines = createInterface({ input: child.stdout });
      const base = await new Promise((ok, fail) => {
        const timer = setTimeout(
          () => fail(new Error("Fixture startup timeout")),
          10000,
        );
        lines.on("line", (l) => {
          const m = l.match(
            /^Luminol Academy CRM: (http:\/\/127\.0\.0\.1:\d+)$/,
          );
          if (m) {
            clearTimeout(timer);
            ok(m[1]);
          }
        });
        child.once("exit", () => {
          clearTimeout(timer);
          fail(new Error("Fixture exited"));
        });
      });
      let cookie = "";
      async function req(path, body) {
        const r = await fetch(base + "/api" + path, {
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
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const data = await r.json();
        if (path === "/login")
          cookie = r.headers.get("set-cookie")?.split(";")[0];
        return { status: r.status, data };
      }
      assert.equal((await req("/login", { email, password })).status, 200);
      const c = await req("/contacts", {
        name: "Synthetic calendar contact",
        email: "calendar-contact@example.test",
        language: "English",
      });
      assert.equal(c.status, 200);
      const start = new Date(Date.now() + 24 * 3600000);
      const event = (hour, more) => ({
        kind: "Psychology consultation",
        title: "Synthetic appointment",
        contact_id: c.data.id,
        staff_id: 1,
        starts_at: new Date(start.getTime() + hour * 3600000).toISOString(),
        ends_at: new Date(
          start.getTime() + (hour + 0.5) * 3600000,
        ).toISOString(),
        ...more,
      });
      const bad = "https://example.test/meeting\r\nX-SYNTHETIC-MARKER:literal";
      const badResponse = await req(
        "/appointments",
        event(0, { meeting_url: bad }),
      );
      assert.equal(
        badResponse.status,
        400,
        "meeting URL must reject controls, not add content lines",
      );
      for (const bad of [
        "https://user:pass@example.test",
        "https://example.test/a b",
        "https://",
        "https:///example.test",
        "https://@example.test",
        "https://\\example.test",
      ])
        assert.equal(
          (await req("/appointments", event(0, { meeting_url: bad }))).status,
          400,
        );
      const valid = "https://example.test/meeting?join=fixture";
      const made = await req(
        "/appointments",
        event(1, {
          title:
            "Synthetic title\r\nX-SYNTHETIC-TEXT:literal " +
            "أهلاً ".repeat(18),
          location: "Synthetic room\rX-SYNTHETIC-LOCATION:literal",
          meeting_url: valid,
        }),
      );
      assert.equal(made.status, 200);
      const legacy = await req("/appointments", event(2, {}));
      assert.equal(legacy.status, 200);
      const sqlite = new DatabaseSync(file);
      try {
        sqlite
          .prepare("UPDATE appointments SET meeting_url=? WHERE id=?")
          .run(bad, legacy.data.id);
      } finally {
        sqlite.close();
      }
      const feed = await req("/me/calendar-feed", {});
      assert.equal(feed.status, 200);
      const res = await fetch(base + feed.data.path);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("referrer-policy"), "no-referrer");
      assert.match(res.headers.get("cache-control"), /private, no-store/);
      assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
      const content = await res.text();
      assert.ok(content.endsWith("\r\n"));
      assert.ok(
        content
          .split("\r\n")
          .every((line) => Buffer.byteLength(line, "utf8") <= 75),
      );
      assert.equal(content.replace(/\r\n/g, "").includes("\r"), false);
      const unfolded = content.replace(/\r\n[ \t]/g, "");
      assert.match(
        unfolded,
        /SUMMARY:Synthetic title\\nX-SYNTHETIC-TEXT:literal/,
      );
      assert.match(
        unfolded,
        /LOCATION:Synthetic room\\nX-SYNTHETIC-LOCATION:literal/,
      );
      assert.ok(unfolded.includes("URL:" + valid));
      assert.equal(unfolded.includes("X-SYNTHETIC-MARKER"), false);
      assert.equal(
        unfolded.split("\r\n").filter((x) => x.startsWith("URL:")).length,
        1,
      );
      assert.equal(
        unfolded.split("\r\n").filter((x) => x === "BEGIN:VEVENT").length,
        2,
      );
      const missing = await fetch(base + "/api/public/calendar/invalid.ics");
      assert.equal(missing.status, 404);
      assert.equal(missing.headers.get("referrer-policy"), "no-referrer");
      assert.equal(missing.headers.get("x-robots-tag"), "noindex, nofollow");
      const revoked = await req("/me/calendar-feed", { off: true });
      assert.equal(revoked.status, 200);
      assert.equal((await fetch(base + feed.data.path)).status, 404);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await once(child, "exit");
      }
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
