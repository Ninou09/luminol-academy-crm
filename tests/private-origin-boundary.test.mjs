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

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "crm-origin-")),
    file = join(dir, "fixture.sqlite");
  const email = "private-origin@example.test",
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
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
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
  async function request(
    path,
    body,
    headers = {},
    method = body === undefined ? "GET" : "POST",
    authenticated = true,
  ) {
    const res = await fetch(origin + "/api" + path, {
      method,
      headers: {
        ...(authenticated && cookie ? { cookie } : {}),
        ...(body === undefined
          ? {}
          : {
              "content-type": "application/json",
              "idempotency-key": randomUUID(),
            }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    return {
      status: res.status,
      data: method === "HEAD" ? null : await res.json(),
      cookie: res.headers.get("set-cookie")?.split(";")[0],
    };
  }
  const login = await request("/login", { email, password });
  assert.equal(login.status, 200);
  cookie = login.cookie;
  const digest = () => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return (
        db.prepare("SELECT value FROM meta WHERE key='digest_last'").get()
          ?.value || null
      );
    } finally {
      db.close();
    }
  };
  return { origin, request, digest };
}

test(
  "cross-origin cookie-authenticated reads cannot trigger background workspace work",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    assert.equal(f.digest(), null);
    const cases = [
      ["foreign Origin", { Origin: "https://other.example.test" }, "GET"],
      [
        "same-site foreign port",
        { Origin: "http://127.0.0.1:1", "Sec-Fetch-Site": "same-site" },
        "GET",
      ],
      ["same-site no Origin", { "Sec-Fetch-Site": "same-site" }, "GET"],
      ["cross-site no Origin", { "Sec-Fetch-Site": "cross-site" }, "GET"],
      ["foreign HEAD", { Origin: "https://other.example.test" }, "HEAD"],
      ["opaque Origin", { Origin: "null" }, "GET"],
    ];
    const observed = [];
    for (const [label, headers, method] of cases) {
      const r = await f.request("/state", undefined, headers, method);
      observed.push([label, r.status]);
    }
    assert.equal(
      f.digest(),
      null,
      "private cross-origin requests must not run a workspace digest",
    );
    assert.deepEqual(
      observed,
      cases.map(([label]) => [label, 403]),
    );
    for (const headers of [
      {},
      { Origin: f.origin, "Sec-Fetch-Site": "same-origin" },
      { "Sec-Fetch-Site": "none" },
    ])
      assert.equal((await f.request("/state", undefined, headers)).status, 200);
    assert.ok(
      f.digest(),
      "legitimate same-origin reads still preserve scheduled workspace behavior",
    );
  },
);

test(
  "public API and bearer-key integrations keep their independent origin boundaries",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const foreign = {
      Origin: "https://other.example.test",
      "Sec-Fetch-Site": "cross-site",
    };
    const publicBooking = await f.request(
      "/public/booking",
      undefined,
      foreign,
      "GET",
      false,
    );
    assert.equal(publicBooking.status, 200);
    const issued = await f.request("/api-keys", { name: "Synthetic key" });
    assert.equal(issued.status, 200);
    assert.equal(
      (
        await f.request(
          "/v1/contacts",
          undefined,
          { ...foreign, Authorization: `Bearer ${issued.data.key}` },
          "GET",
          false,
        )
      ).status,
      200,
    );
    assert.equal(
      (await f.request("/state", undefined, {}, "GET", false)).status,
      401,
    );
    assert.equal((await f.request("/logout", {}, foreign)).status, 403);
    assert.equal(
      (
        await f.request("/state", undefined, {
          Origin: f.origin,
          "Sec-Fetch-Site": "same-origin",
        })
      ).status,
      200,
    );
  },
);
