import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { createServer } from "node:http";

async function receiver(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}
async function fixture(t) {
  const email = "webhook-proof@example.test",
    password = randomBytes(24).toString("base64url");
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
  async function request(path, body) {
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
  return request;
}

test(
  "webhook test and event delivery do not follow redirects to a different receiver",
  { timeout: 30000 },
  async (t) => {
    const unexpected = [];
    const target = await receiver(t, (req, res) => {
      unexpected.push(req.method);
      req.resume();
      res.end("unexpected");
    });
    const direct = [];
    const first = await receiver(t, (req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        direct.push({
          path: req.url,
          body: Buffer.concat(chunks).toString(),
          signature: req.headers["x-luminol-signature"],
        });
        if (req.url === "/redirect") {
          res.writeHead(307, { Location: target + "/unapproved" });
          res.end();
        } else res.end("ok");
      });
    });
    const api = await fixture(t);
    const good = await api("/webhooks", {
      url: first + "/direct",
      events: ["inquiry.created"],
    });
    assert.equal(good.status, 200);
    const tried = await api(`/webhooks/${good.data.id}/test`, {});
    assert.equal(tried.status, 200);
    assert.equal(tried.data.status, "200");
    const payload = direct.find((r) => r.path === "/direct");
    assert.equal(JSON.parse(payload.body).event, "test");
    assert.equal(
      payload.signature,
      "sha256=" +
        createHmac("sha256", good.data.secret)
          .update(payload.body)
          .digest("hex"),
    );
    const bad = await api("/webhooks", {
      url: first + "/redirect",
      events: ["inquiry.created"],
    });
    assert.equal(bad.status, 200);
    const redirected = await api(`/webhooks/${bad.data.id}/test`, {});
    assert.equal(redirected.status, 200);
    const created = await api("/opportunities", {
      name: "Fictional webhook inquiry",
      email: "webhook-event@example.test",
      interest: "Synthetic course",
      owner_id: 1,
      consent: true,
    });
    assert.equal(created.status, 200);
    assert.ok(
      direct.some(
        (r) =>
          r.path === "/direct" &&
          JSON.parse(r.body).event === "inquiry.created",
      ),
    );
    assert.ok(
      direct.some(
        (r) =>
          r.path === "/redirect" &&
          JSON.parse(r.body).event === "inquiry.created",
      ),
    );
    assert.equal(
      unexpected.length,
      0,
      "neither a test nor a real synthetic event should be sent to a redirect target",
    );
    assert.equal(redirected.data.status, "error");
  },
);

test(
  "webhook addresses reject embedded credentials, fragments and malformed URLs",
  { timeout: 30000 },
  async (t) => {
    const api = await fixture(t);
    for (const address of [
      "http://user:synthetic@127.0.0.1:1/path",
      "http://127.0.0.1:1/path#fragment",
      "https://[bad-address/path",
      "https:example.test",
    ]) {
      const r = await api("/webhooks", {
        url: address,
        events: ["payment.received"],
      });
      assert.equal(r.status, 400);
    }
  },
);
