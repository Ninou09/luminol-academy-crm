import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

// Load actual route/owner guard in hosted mode so it never opens or initializes
// a CRM data file. This fixture uses only its own in-memory connection.
process.env.VERCEL = "1";
const { withDatabase } = await import("../server/db.mjs");
const { installOwnerRegistrationRoutes } =
  await import("../server/portal-registration-registry.mjs");
const owner = { id: 1, role: "admin" };
const learner = (n) => "c" + n.toString(36).padStart(24, "0");
const at = "2026-12-27T12:30:00.000Z";
const ref = "crm-contact-" + "a".repeat(32);
const endpoint = "/api/owner/student-registrations";

test("actual guarded registry query: exact older reference, default 100 and global count, no cross-role exposure", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const old = process.env.CRM_OWNER_USER_ID;
  process.env.CRM_OWNER_USER_ID = "1";
  // Dedicated synthetic fixture credentials; never use inherited provider keys.
  process.env.PORTAL_REGISTRATION_TOKEN = "r".repeat(32);
  process.env.N8N_INTAKE_TOKEN = "n".repeat(32);
  process.env.PORTAL_ENQUIRY_STATUS_TOKEN = "s".repeat(32);
  process.env.CRON_SECRET = "c".repeat(32);
  t.after(() => {
    if (old === undefined) delete process.env.CRM_OWNER_USER_ID;
    else process.env.CRM_OWNER_USER_ID = old;
    for (const key of [
      "PORTAL_REGISTRATION_TOKEN",
      "N8N_INTAKE_TOKEN",
      "PORTAL_ENQUIRY_STATUS_TOKEN",
      "CRON_SECRET",
    ])
      delete process.env[key];
  });
  db.exec(`
    CREATE TABLE users(id INTEGER PRIMARY KEY,role TEXT NOT NULL,active INTEGER NOT NULL);
    CREATE TABLE contacts(id INTEGER PRIMARY KEY,created_at TEXT NOT NULL);
    INSERT INTO users VALUES (1,'admin',1),(2,'admin',1),(3,'manager',1),
      (4,'admissions',1),(5,'instructor',1),(6,'academic',1),(7,'finance',1);
  `);
  for (const migration of [
    "020_portal_registration_registry.sql",
    "021_portal_contact_associations.sql",
  ])
    db.exec(
      readFileSync(
        new URL("../server/migrations/" + migration, import.meta.url),
        "utf8",
      ),
    );
  db.prepare("INSERT INTO portal_registry_owner VALUES (1,1,?)").run(at);
  const add = db.prepare(
    "INSERT INTO portal_student_registrations(learner_id,registered_at) VALUES (?,?)",
  );
  for (let n = 0; n < 105; n++) add.run(learner(n), at);
  const selected = learner(104),
    deleted = learner(103),
    reviewed = learner(102),
    retired = learner(101);
  for (const id of [selected, reviewed, retired])
    db.prepare(
      "UPDATE portal_student_registrations SET reviewed_at=?,reviewed_by=1 WHERE learner_id=?",
    ).run(at, id);
  db.prepare(
    "UPDATE portal_student_registrations SET deleted_at=? WHERE learner_id=?",
  ).run(at, deleted);
  db.prepare("INSERT INTO contacts VALUES (7,?)").run(at);
  db.prepare(
    "INSERT INTO crm_portal_contact_references VALUES(?,7,7,?,?,1)",
  ).run(ref, at, at);
  db.prepare(
    "INSERT INTO portal_student_contact_associations VALUES(?,?,?,1)",
  ).run(selected, ref, at);
  const retiredRef = "crm-contact-" + "b".repeat(32);
  db.prepare(
    "INSERT INTO crm_portal_contact_references VALUES(?,NULL,8,?,?,1)",
  ).run(retiredRef, at, at);
  db.prepare(
    "INSERT INTO portal_student_contact_associations VALUES(?,?,?,1)",
  ).run(retired, retiredRef, at);
  const counts = {
    received: 104,
    reviewed_unassociated: 1,
    associated: 1,
    association_removed: 1,
  };

  const routes = new Map();
  installOwnerRegistrationRoutes({
    get: (path, handler) => routes.set(path, handler),
    post: () => {},
  });
  function lookup(query = {}, user = owner) {
    const response = { status: 200, headers: {}, data: null };
    withDatabase(db, () =>
      routes.get(endpoint)(
        { query, user },
        {
          set: (name, value) => {
            response.headers[name] = value;
          },
          json: (data) => {
            response.data = JSON.parse(JSON.stringify(data));
          },
        },
        (error) => {
          response.status = error.status;
          response.data = { error: error.message };
        },
      ),
    );
    return response;
  }
  const defaultList = lookup();
  assert.equal(defaultList.status, 200);
  assert.equal(defaultList.data.pending, 101);
  assert.deepEqual(defaultList.data.registration_counts, counts);
  assert.equal(defaultList.data.records.length, 100);
  assert.equal(
    defaultList.data.records.some((row) => row.learner_id === selected),
    false,
  );
  assert.equal(
    defaultList.data.records.some((row) => row.learner_id === deleted),
    false,
  );
  assert.equal(
    defaultList.data.records.every((row) => row.reviewed_at === null),
    true,
  );
  assert.deepEqual(
    defaultList.data.records.map((row) => row.learner_id),
    Array.from({ length: 100 }, (_, n) => learner(n)),
  );
  const found = lookup({ learner_id: selected });
  assert.equal(found.status, 200);
  assert.equal(found.headers["Cache-Control"], "no-store");
  assert.deepEqual(found.data, {
    pending: 101,
    registration_counts: counts,
    intake_configured: true,
    records: [
      {
        learner_id: selected,
        registered_at: at,
        reviewed_at: at,
        association: {
          contact_reference: ref,
          contact_id: 7,
          associated_at: at,
          associated_by: 1,
        },
      },
    ],
  });
  for (const id of [deleted, learner(999)])
    assert.deepEqual(lookup({ learner_id: id }).data, {
      pending: 101,
      registration_counts: counts,
      intake_configured: true,
      records: [],
    });
  for (const token of [
    "",
    "too-short",
    "x".repeat(257),
    "n".repeat(32),
    "s".repeat(32),
    "c".repeat(32),
  ]) {
    process.env.PORTAL_REGISTRATION_TOKEN = token;
    const diagnostic = lookup({ learner_id: selected });
    assert.equal(diagnostic.status, 200);
    assert.deepEqual(diagnostic.data, {
      ...found.data,
      intake_configured: false,
    });
    assert.deepEqual(Object.keys(diagnostic.data).sort(), [
      "intake_configured",
      "pending",
      "records",
      "registration_counts",
    ]);
  }
  process.env.PORTAL_REGISTRATION_TOKEN = "r".repeat(32);
  assert.deepEqual(lookup({ learner_id: selected }).data, found.data);
  for (const query of [
    { learner_id: "" },
    { learner_id: "abc" },
    { learner_id: selected + "\n" },
    { learner_id: selected + "x" },
    { learner_id: selected.toUpperCase() },
    { learner_id: [selected, selected] },
    { learner_id: { ref: selected } },
    { learner_id: selected, email: "fixture@example.test" },
    { name: "fixture" },
  ]) {
    const result = lookup(query);
    assert.equal(result.status, 400, JSON.stringify(query));
    assert.deepEqual(Object.keys(result.data), ["error"]);
  }
  for (const user of [
    null,
    { id: 2, role: "admin" },
    { id: 3, role: "manager" },
    { id: 4, role: "admissions" },
    { id: 5, role: "instructor" },
    { id: 6, role: "academic" },
    { id: 7, role: "finance" },
  ]) {
    for (const query of [{}, { learner_id: selected }, { learner_id: "bad" }]) {
      const result = lookup(query, user);
      assert.equal(result.status, 403);
      assert.deepEqual(Object.keys(result.data), ["error"]);
      assert.equal(JSON.stringify(result.data).includes(selected), false);
      assert.equal(JSON.stringify(result.data).includes(ref), false);
    }
  }
  delete process.env.CRM_OWNER_USER_ID;
  assert.equal(lookup({ learner_id: selected }).status, 403);
  process.env.CRM_OWNER_USER_ID = "2";
  assert.equal(
    lookup({ learner_id: selected }, { id: 2, role: "admin" }).status,
    403,
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM portal_student_registrations").get().n,
    105,
  );
});
