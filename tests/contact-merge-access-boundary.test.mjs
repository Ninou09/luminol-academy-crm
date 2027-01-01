import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

async function fixture(t) {
  const email = "synthetic-intake-owner@example.test",
    password = randomBytes(24).toString("base64url");
  const folder = mkdtempSync(join(tmpdir(), "crm-api-scope-"));
  const dbPath = join(folder, "synthetic.sqlite");
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      PATH: process.env.PATH || "",
      NODE_ENV: "test",
      CRM_DB: dbPath,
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
    rmSync(folder, { recursive: true, force: true });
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
    header = {},
    method = "POST",
    staff = true,
  ) {
    const res = await fetch(origin + "/api" + path, {
      method: body === undefined ? "GET" : method,
      headers: {
        ...(staff && cookie ? { cookie } : {}),
        ...(body === undefined
          ? {}
          : {
              "content-type": "application/json",
              "idempotency-key": randomUUID(),
            }),
        ...header,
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

  const state = () => request("/state");
  const create = (name, email, phone, consent = true) =>
    request("/contacts", { name, email, phone, consent });
  const portal = (id) => request(`/contacts/${id}/portal-link`, {});
  const feedback = (id) =>
    request("/feedback", { contact_id: id, about: "Synthetic survey" });
  const intake = async (id) => {
    const specialist = await request("/users", {
      name: "Synthetic specialist",
      role: "instructor",
    });
    assert.equal(specialist.status, 200);
    const start = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const end = new Date(Date.parse(start) + 60 * 60 * 1000).toISOString();
    const appointment = await request("/appointments", {
      title: "Synthetic consultation",
      kind: "Psychology consultation",
      contact_id: id,
      staff_id: specialist.data.id,
      starts_at: start,
      ends_at: end,
      status: "Scheduled",
    });
    assert.equal(appointment.status, 200);
    return request(`/contacts/${id}/intake-link`, {});
  };
  const remove = (id) => request(`/contacts/${id}`, {}, {}, "DELETE");
  const restore = (id) => request(`/trash/${id}/restore`, {});
  const publicGet = (path) => request(path, undefined, {}, "GET", false);
  const publicPost = (path, body) => request(path, body, {}, "POST", false);
  const hash = (v) => createHash("sha256").update(v).digest("hex");
  const withDb = (fn) => {
    const db = new DatabaseSync(dbPath);
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  return {
    state,
    create,
    portal,
    feedback,
    intake,
    remove,
    restore,
    publicGet,
    publicPost,
    hash,
    withDb,
    merge: (keep, from) =>
      request(`/contacts/${keep}/merge`, { from_id: from }),
  };
}

test(
  "manual contact merge cannot silently broaden bearer access or marketing consent",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const a = await f.create(
      "Synthetic Keep",
      "synthetic-keep@example.test",
      "0555123401",
      false,
    );
    const b = await f.create(
      "Synthetic Source",
      "synthetic-source@example.test",
      "0555123402",
      true,
    );
    const c = await f.create(
      "Synthetic Untouched",
      "synthetic-untouched@example.test",
      "0555123403",
      true,
    );
    for (const x of [a, b, c]) assert.equal(x.status, 200);
    const keep = a.data.id,
      from = b.data.id,
      untouched = c.data.id;
    const keepPortal = (await f.portal(keep)).data.token;
    const fromPortal = (await f.portal(from)).data.token;
    const unaffectedPortal = (await f.portal(untouched)).data.token;
    const keepFeedback = (await f.feedback(keep)).data.token;
    const fromFeedback = (await f.feedback(from)).data.token;
    const keepIntake = await f.intake(keep),
      fromIntake = await f.intake(from);
    assert.equal(keepIntake.status, 200);
    assert.equal(fromIntake.status, 200);
    const botA = "synthetic-" + randomUUID(),
      botB = "synthetic-" + randomUUID();
    f.withDb((db) => {
      const add = db.prepare(
        "INSERT INTO bot_sessions (token,contact_id,lang,created_at) VALUES (?,?,?,?)",
      );
      add.run(botA, keep, "en", new Date().toISOString());
      add.run(botB, from, "en", new Date().toISOString());
    });
    assert.equal((await f.publicGet("/portal/" + keepPortal)).status, 200);
    assert.equal(
      (await f.publicGet("/public/feedback/" + fromFeedback)).status,
      200,
    );
    const merged = await f.merge(keep, from);
    assert.equal(merged.status, 200);
    const after = (await f.state()).data;
    const outcomes = {
      keepPortal: (await f.publicGet("/portal/" + keepPortal)).status,
      fromPortal: (await f.publicGet("/portal/" + fromPortal)).status,
      keepFeedback: (await f.publicGet("/public/feedback/" + keepFeedback))
        .status,
      fromFeedback: (await f.publicGet("/public/feedback/" + fromFeedback))
        .status,
      keepIntake: (await f.publicGet("/public/intake/" + keepIntake.data.token))
        .status,
      fromIntake: (await f.publicGet("/public/intake/" + fromIntake.data.token))
        .status,
      botSessions: f.withDb(
        (db) =>
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM bot_sessions WHERE contact_id=?",
            )
            .get(keep).n,
      ),
      consent: after.contacts.find((c) => c.id === keep).consent,
    };
    assert.deepEqual(outcomes, {
      keepPortal: 404,
      fromPortal: 404,
      keepFeedback: 404,
      fromFeedback: 404,
      keepIntake: 404,
      fromIntake: 404,
      botSessions: 0,
      consent: 0,
    });
    assert.equal(
      after.contacts.some((c) => c.id === from),
      false,
    );
    assert.equal(
      after.appointments.filter((x) => x.contact_id === keep).length,
      2,
    );
    assert.equal(
      f.withDb(
        (db) =>
          db
            .prepare("SELECT COUNT(*) AS n FROM feedback WHERE contact_id=?")
            .get(keep).n,
      ),
      2,
    );
    assert.equal(
      (await f.publicGet("/portal/" + unaffectedPortal)).status,
      200,
    );
    const replacement = (await f.portal(keep)).data.token;
    assert.equal((await f.publicGet("/portal/" + replacement)).status, 200);
  },
);
test(
  "an owner merge preserves only mutual existing marketing consent",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    for (const [i, [keepConsent, fromConsent, expected]] of [
      [true, false, 0],
      [true, true, 1],
      [false, false, 0],
    ].entries()) {
      const keep = await f.create(
        "Synthetic keep " + i,
        "synthetic-keep-" + i + "@example.test",
        "055512350" + i,
        keepConsent,
      );
      const from = await f.create(
        "Synthetic from " + i,
        "synthetic-from-" + i + "@example.test",
        "055512360" + i,
        fromConsent,
      );
      assert.equal(keep.status, 200);
      assert.equal(from.status, 200);
      assert.equal((await f.merge(keep.data.id, from.data.id)).status, 200);
      const after = (await f.state()).data.contacts.find(
        (c) => c.id === keep.data.id,
      );
      assert.equal(after.consent, expected);
    }
  },
);
