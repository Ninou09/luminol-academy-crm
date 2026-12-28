import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { paymentReviewContact } from "../src/payment-review.ts";

// Native SQLite fixture and actual route handler; never open a CRM data file.
process.env.VERCEL = "1";
const { withDatabase } = await import("../server/db.mjs");
const { installOwnerRegistrationRoutes } = await import("../server/portal-registration-registry.mjs");
const at = "2026-12-27T12:30:00.000Z";
const later = "2026-12-27T12:31:00.000Z";
const learner = (n) => "c" + n.repeat(24);
const reference = (n) => "crm-contact-" + n.repeat(32);
const endpoint = "/api/owner/student-registrations/:learnerId/payment-review";
const owner = { id: 1, role: "admin", rights: {} };
const selection = { learner_id: learner("a"), contact_reference: reference("a"), contact_id: 7, contact_created_at: at };

test("exact payment review routing requires owner, finance permission and current associated contact", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const old = process.env.CRM_OWNER_USER_ID;
  process.env.CRM_OWNER_USER_ID = "1";
  t.after(() => { if (old === undefined) delete process.env.CRM_OWNER_USER_ID; else process.env.CRM_OWNER_USER_ID = old; });
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE users(id INTEGER PRIMARY KEY,role TEXT NOT NULL,active INTEGER NOT NULL);
    CREATE TABLE contacts(id INTEGER PRIMARY KEY,created_at TEXT NOT NULL,name TEXT NOT NULL);
    INSERT INTO users VALUES (1,'admin',1),(2,'admin',1),(3,'manager',1),(4,'admissions',1),(5,'instructor',1),(6,'finance',1);
  `);
  for (const migration of ["020_portal_registration_registry.sql", "021_portal_contact_associations.sql"])
    db.exec(readFileSync(new URL("../server/migrations/" + migration, import.meta.url), "utf8"));
  db.prepare("INSERT INTO portal_registry_owner VALUES (1,1,?)").run(at);
  for (const id of ["a", "b", "c", "d"]) db.prepare("INSERT INTO portal_student_registrations(learner_id,registered_at) VALUES (?,?)").run(learner(id), at);
  for (const id of ["a", "b", "d"]) db.prepare("UPDATE portal_student_registrations SET reviewed_at=?,reviewed_by=1 WHERE learner_id=?").run(at, learner(id));
  const addContact = (id, created) => db.prepare("INSERT INTO contacts VALUES(?,?,?)").run(id, created, "Synthetic private name");
  for (const [letter, id] of [["a",7],["b",8]]) {
    addContact(id, at);
    db.prepare("INSERT INTO crm_portal_contact_references VALUES(?,?,?,?,?,1)").run(reference(letter), id, id, at, at);
    db.prepare("INSERT INTO portal_student_contact_associations VALUES(?,?,?,1)").run(learner(letter), reference(letter), at);
  }
  function capture(options) {
    const routes = new Map();
    installOwnerRegistrationRoutes({ get: (path, handler) => routes.set(path, handler), post: () => {} }, options);
    return (id = learner("a"), user = owner, query = {}) => {
      const response = { status: 200, headers: {}, data: null };
      withDatabase(db, () => routes.get(endpoint)({ params: { learnerId: id }, user, query }, { set(name, value) { response.headers[name] = value; }, json(data) { response.data = JSON.parse(JSON.stringify(data)); } }, (error) => { response.status = error.status; }));
      return response;
    };
  }
  const review = capture({ canFinance: (u) => u.role === "admin" && u.rights?.finance !== false });
  const before = db.prepare("SELECT * FROM portal_student_contact_associations ORDER BY learner_id").all();
  assert.deepEqual(review(), { status: 200, headers: { "Cache-Control": "no-store" }, data: { selection } });
  assert.deepEqual(review(learner("b")).data.selection, { learner_id: learner("b"), contact_reference: reference("b"), contact_id: 8, contact_created_at: at });
  for (const id of [learner("c"),learner("d"),learner("e")]) assert.equal(review(id).status, 404);
  assert.equal(review("invalid").status, 400);
  assert.equal(review(learner("a"),owner,{ contact_id: 8 }).status, 400);
  assert.equal(review(learner("a"),{...owner,rights:{finance:false}}).status,403);
  assert.equal(capture()().status,403,"missing finance guard fails closed");
  for (const [id,role] of [[2,"admin"],[3,"manager"],[4,"admissions"],[5,"instructor"],[6,"finance"]]) assert.equal(review(learner("a"),{id,role,rights:{finance:true}}).status,403);
  assert.deepEqual(db.prepare("SELECT * FROM portal_student_contact_associations ORDER BY learner_id").all(),before);
  db.prepare("DELETE FROM contacts WHERE id=7").run();
  assert.equal(review().status,404);
  addContact(7,later);
  assert.equal(review().status,404,"reused row ID must not restore association");
  db.prepare("UPDATE portal_student_registrations SET deleted_at=? WHERE learner_id=?").run(later,learner("b"));
  assert.equal(review(learner("b")).status,404);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM portal_student_contact_associations").get().n,2);
});

test("client opens only the exact current contact snapshot, without claiming payment verification", () => {
  const registration = { learner_id: selection.learner_id, reviewed_at: at, association: { contact_reference: selection.contact_reference, contact_id: 7 } };
  const contacts = [{ id: 7, created_at: at }, { id: 8, created_at: at }];
  assert.equal(paymentReviewContact(registration,selection,contacts),7);
  for (const wrong of [null,{...selection,learner_id:learner("b")},{...selection,contact_reference:reference("b")},{...selection,contact_id:8},{...selection,contact_created_at:later}]) assert.equal(paymentReviewContact(registration,wrong,contacts),null);
  assert.equal(paymentReviewContact(registration,selection,[{id:7,created_at:later}]),null);
  assert.equal(paymentReviewContact({...registration,reviewed_at:null},selection,contacts),null);
  assert.equal(paymentReviewContact({...registration,association:{...registration.association,contact_id:null}},selection,contacts),null);
});
