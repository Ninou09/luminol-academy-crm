import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Fresh in-memory CRM; explicit synthetic-only environment, never inherit keys.
async function start(t, configured = true, options = {}) {
  const password = options.password || randomBytes(24).toString("base64url");
  const intake = randomBytes(32).toString("hex");
  const token = options.reuseIntake ? intake : randomBytes(32).toString("hex");
  const statusToken = randomBytes(32).toString("hex");
  const ownerEmail = "registry-owner@example.test";
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      PATH: process.env.PATH || "",
      NODE_ENV: "test",
      CRM_DB: options.database || ":memory:",
      VERCEL: "0",
      SEED_SAMPLE_DATA: "0",
      ADMIN_EMAIL: ownerEmail,
      ADMIN_PASSWORD: password,
      PORT: "0",
      N8N_INTAKE_TOKEN: intake,
      PORTAL_ENQUIRY_STATUS_TOKEN: statusToken,
      PORTAL_REGISTRATION_TOKEN: token,
      ...(configured ? { CRM_OWNER_USER_ID: options.ownerId || "1" } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const kill = setTimeout(() => child.kill("SIGKILL"), 2000);
      try {
        await exited;
      } finally {
        clearTimeout(kill);
      }
    }
  }
  t.after(stop);
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("CRM startup timeout")),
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
      reject(new Error("CRM exited before ready"));
    });
  });
  async function request(
    path,
    {
      body,
      method = body === undefined ? "GET" : "POST",
      cookie,
      bearer,
      originHeader,
    } = {},
  ) {
    const res = await fetch(origin + path, {
      method,
      headers: {
        ...(body === undefined
          ? {}
          : {
              "content-type": "application/json",
              "idempotency-key": randomUUID(),
            }),
        ...(cookie ? { cookie } : {}),
        ...(bearer ? { authorization: "Bearer " + bearer } : {}),
        ...(originHeader ? { origin: originHeader } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    return { status: res.status, data: await res.json(), headers: res.headers };
  }
  async function login(email) {
    const res = await request("/api/login", { body: { email, password } });
    assert.equal(res.status, 200);
    return res.headers.get("set-cookie").split(";")[0];
  }
  return {
    request,
    login,
    owner: await login(ownerEmail),
    password,
    token,
    intake,
    statusToken,
    stop,
  };
}
const route = "/api/integrations/portal/registrations";
const ownerRoute = "/api/owner/student-registrations";
const learner = (letter) => "c" + letter.repeat(24);
const event = (
  id,
  deletion = false,
  at = deletion ? "2026-12-27T12:31:00.000Z" : "2026-12-27T12:30:00.000Z",
) => ({
  contract_version: 1,
  external_id: `website:registration${deletion ? "-deleted" : ""}:${id}`,
  learner_id: id,
  event: deletion ? "VERIFIED_STUDENT_DELETED" : "VERIFIED_STUDENT_REGISTERED",
  verified_at: at,
  scope: "ACCOUNT_ADMINISTRATION_ONLY",
});

test(
  "owner registry fails closed without an explicit immutable owner binding",
  { timeout: 30000 },
  async (t) => {
    const { request, owner, token } = await start(t, false);
    assert.equal(
      (await request(route, { body: event(learner("a")), bearer: token }))
        .status,
      503,
    );
    assert.equal((await request(ownerRoute, { cookie: owner })).status, 403);
    assert.equal(
      (await request("/api/state", { cookie: owner })).data.permissions
        .ownerRegistry,
      false,
    );
  },
);

test(
  "actual CRM HTTP registry is owner-only, strict, idempotent and terminal on deletion",
  { timeout: 60000 },
  async (t) => {
    const { request, login, owner, password, token, intake, statusToken } =
      await start(t);
    const a = learner("a"),
      b = learner("b"),
      c = learner("c");
    const received = (body, bearer = token) => request(route, { body, bearer });
    const list = (cookie) => request(ownerRoute, { cookie });
    const review = (id, cookie = owner) =>
      request(`${ownerRoute}/${id}/review`, { cookie, body: {} });
    assert.equal((await request(route, { body: event(a) })).status, 401);
    for (const other of [intake, statusToken])
      assert.equal((await received(event(a), other)).status, 401);
    for (const invalid of [
      { ...event(a), email: "person@example.test" },
      { ...event(a), learner_id: "user_clerk" },
      { ...event(a), external_id: "website:registration:" + b },
      { ...event(a), verified_at: "2026-02-31T12:00:00.000Z" },
      { ...event(a), scope: "MARKETING" },
    ])
      assert.equal((await received(invalid)).status, 400);
    assert.equal(
      (
        await request(route, {
          body: event(a),
          bearer: token,
          originHeader: "https://foreign.example",
        })
      ).status,
      403,
    );
    const first = await received(event(a));
    assert.equal(first.status, 200);
    assert.equal(first.data.status, "NEW");
    assert.equal(first.data.replayed, false);
    assert.equal(first.headers.get("cache-control"), "no-store");
    const dup = await received(event(a));
    assert.equal(dup.data.replayed, true);
    assert.equal(
      (await received({ ...event(a), verified_at: "2026-12-27T12:31:00.000Z" }))
        .status,
      409,
    );
    assert.equal((await list()).status, 401);
    const state = (await request("/api/state", { cookie: owner })).data;
    assert.equal(state.permissions.ownerRegistry, true);
    assert.equal(state.contacts.length, 0);
    assert.equal(state.enrollments.length, 0);
    assert.equal(state.users.length, 1);
    assert.deepEqual((await list(owner)).data, {
      pending: 1,
      records: [
        {
          learner_id: a,
          registered_at: event(a).verified_at,
          reviewed_at: null,
        },
      ],
    });
    for (const role of ["admin", "manager", "admissions", "instructor"]) {
      const email = `registry-${role}@example.test`;
      assert.equal(
        (
          await request("/api/users", {
            cookie: owner,
            body: { name: role, email, role, password },
          })
        ).status,
        200,
      );
      const cookie = await login(email);
      const s = await request("/api/state", { cookie });
      assert.equal(s.data.permissions.ownerRegistry, false);
      assert.equal(s.data.portalStudentRegistrations, undefined);
      assert.equal((await list(cookie)).status, 403);
      assert.equal((await review(a, cookie)).status, 403);
      if (role === "admin") {
        for (const [path, body, method] of [
          ["/api/users/1/role", { role: "manager" }, "PATCH"],
          ["/api/users/1", { email: "takeover@example.test" }, "PATCH"],
          ["/api/users/1/password", { password }, "POST"],
          ["/api/users/1/2fa/reset", {}, "POST"],
          ["/api/users/1/access", { rights: {} }, "PATCH"],
          ["/api/admin/clean-start", { confirm: "DELETE" }, "POST"],
          [
            "/api/admin/import-workbook",
            { mode: "replace", confirm: "IMPORT", sheets: { Contacts: [] } },
            "POST",
          ],
        ])
          assert.equal(
            (await request(path, { cookie, body, method })).status,
            403,
            path,
          );
        assert.equal(
          (await request("/api/admin/backup", { cookie })).status,
          403,
        );
      }
    }
    const marked = await review(a);
    assert.equal(marked.status, 200);
    assert.ok(marked.data.record.reviewed_at);
    assert.deepEqual((await review(a)).data, marked.data);
    assert.equal((await list(owner)).data.pending, 0);
    assert.equal((await received(event(a, true))).data.status, "DELETED");
    assert.equal((await review(a)).status, 404);
    assert.equal((await received(event(a))).data.status, "DELETED");
    assert.equal((await received(event(b, true))).data.status, "DELETED");
    assert.equal((await received(event(b))).data.status, "DELETED");
    assert.equal((await received(event(b, true))).data.replayed, true);
    assert.deepEqual((await list(owner)).data, { pending: 0, records: [] });
    assert.equal((await received(event(c))).data.status, "NEW");
    assert.equal((await list(owner)).data.pending, 1);
  },
);

// An existing binding cannot be transferred by replacing an environment value, or
// by logging in as another Director. The service also rejects credential reuse.
test(
  "owner designation cannot transfer across restarts or reuse the intake key",
  { timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "crm-owner-fixture-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const database = join(dir, "registry.sqlite");
    const first = await start(t, true, { database, reuseIntake: true });
    assert.equal(
      (
        await first.request(route, {
          body: event(learner("x")),
          bearer: first.token,
        })
      ).status,
      503,
    );
    const created = await first.request("/api/users", {
      cookie: first.owner,
      body: {
        name: "Other director",
        email: "other-director@example.test",
        role: "admin",
        password: first.password,
      },
    });
    assert.equal(created.status, 200);
    await first.stop();
    const second = await start(t, true, {
      database,
      password: first.password,
      ownerId: String(created.data.id),
    });
    const other = await second.login("other-director@example.test");
    for (const cookie of [second.owner, other])
      assert.equal((await second.request(ownerRoute, { cookie })).status, 403);
    assert.equal(
      (
        await second.request(route, {
          body: event(learner("x")),
          bearer: second.token,
        })
      ).status,
      503,
    );
    assert.equal(
      (
        await second.request("/api/users/1/password", {
          cookie: other,
          body: { password: second.password },
        })
      ).status,
      403,
    );
    await second.stop();
    const restored = await start(t, true, {
      database,
      password: first.password,
    });
    assert.equal(
      (await restored.request(ownerRoute, { cookie: restored.owner })).status,
      200,
    );
  },
);
