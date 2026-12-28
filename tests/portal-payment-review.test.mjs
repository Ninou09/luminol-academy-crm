import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { localPaymentReviewContext, paymentReviewContact } from "../src/payment-review.ts";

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


test("local accounting context follows exact enrollment, cohort and payment rows without inferring access or funds", () => {
  const data = {
    charges: [
      { id: 11, contact_id: 7, enrollment_id: 21, label: "Same title" },
      { id: 12, contact_id: 8, enrollment_id: 22, label: "Same title" },
      { id: 13, contact_id: 7, enrollment_id: null, label: "Same title" },
    ],
    enrollments: [{ id: 21, contact_id: 7, cohort_id: 31 }, { id: 22, contact_id: 8, cohort_id: 32 }],
    cohorts: [{ id: 31, program_id: 41, name: "Fixture cohort" }, { id: 32, program_id: 42, name: "Other cohort" }],
    programs: [{ id: 41, name: "Fixture programme" }, { id: 42, name: "Other programme" }],
    payments: [ { id: 51, charge_id: 11, contact_id: 7, amount: 1000 }, { id: 52, charge_id: 11, contact_id: 7, amount: 500 }, { id: 53, charge_id: 12, contact_id: 8, amount: 1500 }, { id: 54, charge_id: 13, contact_id: 7, amount: 1500 } ],
  };
  assert.deepEqual(localPaymentReviewContext(7, 11, data), {
    kind: "linked", chargeId: 11, enrollmentId: 21, cohortId: 31, cohortName: "Fixture cohort", programId: 41, programName: "Fixture programme", paymentIds: [51,52], paymentsAmbiguous: false,
  });
  assert.deepEqual(localPaymentReviewContext(7, 13, data), {
    kind: "unlinked", chargeId: 13, paymentIds: [54], paymentsAmbiguous: false,
  });
  assert.equal(localPaymentReviewContext(7,12,data),null);
  assert.equal(localPaymentReviewContext(7,999,data),null);
  assert.equal(localPaymentReviewContext(7,11,{...data,charges:[...data.charges,data.charges[0]]}),null);
  for (const snapshot of [
    {...data,charges:[{...data.charges[0],enrollment_id:22}]},
    {...data,charges:[{...data.charges[0],enrollment_id:"21"}]},
    {...data,charges:[{...data.charges[0],enrollment_id:undefined}]},
    {...data,enrollments:[]},
    {...data,enrollments:[...data.enrollments,data.enrollments[0]]},
    {...data,cohorts:[]},
    {...data,programs:[]},
    {...data,programs:[...data.programs,data.programs[0]]},
  ]) {
    const result = localPaymentReviewContext(7,11,snapshot);
    assert.equal(result.kind,"ambiguous");
    assert.ok(!("enrollmentId" in result));
  }
  const malformed = localPaymentReviewContext(7,11,{...data,payments:[...data.payments,{id:51,charge_id:12,contact_id:8},{id:55,charge_id:11,contact_id:8},{id:"56",charge_id:11,contact_id:7}]});
  assert.deepEqual(malformed.paymentIds,[52]);
  assert.equal(malformed.paymentsAmbiguous,true);
  const empty = localPaymentReviewContext(7,11,{...data,payments:[]});
  assert.deepEqual(empty.paymentIds,[]);
  assert.equal(empty.paymentsAmbiguous,false);
});
