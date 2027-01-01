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
  const create = (name, email, phone) =>
    request("/contacts", { name, email, phone, consent: true });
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
  };
}
test(
  "restoring a deleted contact never revives its old portal or survey links",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const made = await f.create(
      "Synthetic Trash A",
      "synthetic-trash-a@example.test",
      "0555123401",
    );
    assert.equal(made.status, 200);
    const id = made.data.id;
    const portal = (await f.portal(id)).data.token;
    const survey = (await f.feedback(id)).data.token;
    const other = await f.create(
      "Synthetic Untouched",
      "synthetic-untouched@example.test",
      "0555123403",
    );
    assert.equal(other.status, 200);
    const untouched = (await f.portal(other.data.id)).data.token;
    assert.equal((await f.publicGet("/portal/" + portal)).status, 200);
    assert.equal(
      (
        await f.publicPost("/public/feedback/" + survey, {
          rating: 4,
          comment: "Synthetic answer",
        })
      ).status,
      200,
    );
    assert.equal((await f.remove(id)).status, 200);
    assert.equal((await f.publicGet("/portal/" + portal)).status, 404);
    assert.equal((await f.publicGet("/public/feedback/" + survey)).status, 404);
    const trash = (await f.state()).data.trash.find(
      (t) => t.kind === "contacts" && t.label.includes("Synthetic Trash A"),
    );
    assert.ok(trash);
    // New deletion copies must not retain old link verifiers.
    const payload = f.withDb(
      (db) =>
        db.prepare("SELECT payload FROM trash WHERE id=?").get(trash.id)
          .payload,
    );
    const retainedPortal = payload.includes(f.hash(portal));
    const retainedSurvey = payload.includes(f.hash(survey));
    // Simulate older recoverable copies that still held verifiers.
    f.withDb((db) => {
      const groups = JSON.parse(payload);
      groups.find((g) => g.table === "contacts").rows[0].portal_token_hash =
        f.hash(portal);
      groups.find((g) => g.table === "feedback").rows[0].token_hash =
        f.hash(survey);
      db.prepare("UPDATE trash SET payload=? WHERE id=?").run(
        JSON.stringify(groups),
        trash.id,
      );
    });
    assert.equal((await f.restore(trash.id)).status, 200);
    const oldPortal = (await f.publicGet("/portal/" + portal)).status;
    const oldSurvey = (await f.publicGet("/public/feedback/" + survey)).status;
    assert.deepEqual(
      { retainedPortal, retainedSurvey, oldPortal, oldSurvey },
      {
        retainedPortal: false,
        retainedSurvey: false,
        oldPortal: 404,
        oldSurvey: 404,
      },
    );
    const after = (await f.state()).data;
    assert.ok(after.contacts.some((c) => c.id === id));
    const historical = f.withDb((db) =>
      db
        .prepare("SELECT rating,comment FROM feedback WHERE contact_id=?")
        .get(id),
    );
    assert.equal(historical.rating, 4);
    assert.equal(historical.comment, "Synthetic answer");
    const replacement = (await f.portal(id)).data.token;
    assert.equal((await f.publicGet("/portal/" + replacement)).status, 200);
    assert.equal((await f.publicGet("/portal/" + untouched)).status, 200);
  },
);
test(
  "contact deletion removes access-only intake and chat sessions rather than trashing them",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const made = await f.create(
      "Synthetic Trash B",
      "synthetic-trash-b@example.test",
      "0555123402",
    );
    assert.equal(made.status, 200);
    const id = made.data.id;
    const issued = await f.intake(id);
    assert.equal(issued.status, 200);
    const intake = issued.data.token;
    assert.equal((await f.publicGet("/public/intake/" + intake)).status, 200);
    const bot = "synthetic-" + randomUUID();
    f.withDb((db) =>
      db
        .prepare(
          "INSERT INTO bot_sessions(token,contact_id,lang,created_at) VALUES (?,?,?,?)",
        )
        .run(bot, id, "en", new Date().toISOString()),
    );
    assert.equal((await f.remove(id)).status, 200);
    const trash = (await f.state()).data.trash.find(
      (t) => t.kind === "contacts" && t.label.includes("Synthetic Trash B"),
    );
    assert.ok(trash);
    const payload = f.withDb(
      (db) =>
        db.prepare("SELECT payload FROM trash WHERE id=?").get(trash.id)
          .payload,
    );
    assert.ok(!payload.includes(f.hash(intake)));
    assert.ok(!payload.includes(bot));
    f.withDb((db) => {
      const groups = JSON.parse(payload);
      groups.unshift(
        {
          table: "intake_links",
          rows: [
            {
              id: 1,
              contact_id: id,
              token_hash: f.hash(intake),
              created_at: new Date().toISOString(),
              answered_at: "",
            },
          ],
        },
        {
          table: "bot_sessions",
          rows: [
            {
              id: 1,
              contact_id: id,
              token: bot,
              lang: "en",
              created_at: new Date().toISOString(),
            },
          ],
        },
      );
      db.prepare("UPDATE trash SET payload=? WHERE id=?").run(
        JSON.stringify(groups),
        trash.id,
      );
    });
    assert.equal((await f.restore(trash.id)).status, 200);
    assert.equal((await f.publicGet("/public/intake/" + intake)).status, 404);
    assert.equal(
      f.withDb(
        (db) =>
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM bot_sessions WHERE contact_id=?",
            )
            .get(id).n,
      ),
      0,
    );
  },
);
