import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

// Native in-memory synthetic records; no workspace data or provider calls.
process.env.VERCEL = "1";
const { withDatabase } = await import("../server/db.mjs");
const { canAccessAppointment, scopedAppointmentSnapshot } =
  await import("../server/appointment-scope.mjs");

test("appointment snapshots follow exact staff assignment and retain authored notes only", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE appointments(id INTEGER PRIMARY KEY, staff_id INTEGER, contact_id INTEGER, starts_at TEXT, title TEXT);
    CREATE TABLE session_notes(appointment_id INTEGER PRIMARY KEY, user_id INTEGER, text TEXT);
    CREATE TABLE reminders(id INTEGER PRIMARY KEY, kind TEXT, ref_id INTEGER, contact_id INTEGER, sent_at TEXT);
    INSERT INTO appointments VALUES
      (1,2,7,'2027-01-01','Synthetic A'),
      (2,3,7,'2027-01-02','Synthetic B'),
      (3,NULL,7,'2027-01-03','Synthetic unassigned'),
      (4,2,NULL,'2027-01-04','Synthetic personal time'),
      (5,3,8,'2027-01-05','Synthetic other contact');
    INSERT INTO session_notes VALUES (1,2,'A private note'),(2,3,'B private note'),(5,2,'Earlier assignment note');
    INSERT INTO reminders VALUES
      (1,'appointment',1,7,'2027-01-01'),
      (2,'appointment',2,7,'2027-01-01'),
      (3,'appointment',3,7,'2027-01-01'),
      (4,'appointment',4,NULL,'2027-01-01'),
      (5,'appointment',5,8,'2027-01-01'),
      (6,'appointment',1,8,'2027-01-01'),
      (7,'appointment',1,7,'2026-01-01'),
      (8,'appointment',99,7,'2027-01-01'),
      (9,'payment',21,7,'2027-01-01'),(10,'payment',22,8,'2027-01-01'),
      (11,'payment',21,8,'2027-01-01'),(12,'waitlist',31,7,'2027-01-01'),
      (13,'waitlist',32,8,'2027-01-01'),(14,'waitlist',31,8,'2027-01-01'),
      (15,'unknown',1,7,'2027-01-01');
  `);
  const a = { id: 2, role: "instructor" },
    b = { id: 3, role: "instructor" };
  const owner = { id: 1, role: "admin" },
    desk = { id: 4, role: "admissions" };
  const snapshot = (user, scope) =>
    withDatabase(db, () =>
      scopedAppointmentSnapshot(user, "2026-12-01", scope),
    );
  const ids = (rows) => rows.map((r) => r.id).sort((a, b) => a - b);
  assert.deepEqual(ids(snapshot(a).appointments), [1, 4]);
  assert.deepEqual(ids(snapshot(b).appointments), [2, 5]);
  assert.deepEqual(
    snapshot(a).sessionNotes.map((n) => n.appointment_id),
    [1],
  );
  assert.deepEqual(
    snapshot(b).sessionNotes.map((n) => n.appointment_id),
    [2],
  );
  assert.deepEqual(ids(snapshot(a).reminders), [1, 4]);
  assert.deepEqual(ids(snapshot(b).reminders), [2, 5]);
  for (const user of [owner, desk]) {
    assert.deepEqual(ids(snapshot(user).appointments), [1, 2, 3, 4, 5]);
    assert.deepEqual(
      ids(snapshot(user).reminders),
      [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15],
    );
    assert.deepEqual(snapshot(user).sessionNotes, []);
  }
  assert.deepEqual(
    ids(
      snapshot(a, {
        charges: [{ id: 21, contact_id: 7 }],
        waitlists: [{ id: 31, contact_id: 7 }],
      }).reminders,
    ),
    [1, 4, 9, 12],
  );
  assert.equal(canAccessAppointment(a, { staff_id: 2 }), true);
  assert.equal(canAccessAppointment(a, { staff_id: 3 }), false);
  assert.equal(canAccessAppointment(a, { staff_id: null }), false);
  assert.equal(canAccessAppointment(owner, { staff_id: null }), true);

  db.exec("UPDATE appointments SET staff_id=3 WHERE id=1");
  assert.deepEqual(ids(snapshot(a).appointments), [4]);
  assert.deepEqual(snapshot(a).sessionNotes, []);
  assert.deepEqual(ids(snapshot(a).reminders), [4]);
  assert.deepEqual(ids(snapshot(b).appointments), [1, 2, 5]);
  assert.deepEqual(
    snapshot(b).sessionNotes.map((n) => n.appointment_id),
    [2],
  );
  assert.deepEqual(ids(snapshot(b).reminders), [1, 2, 5]);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM session_notes").get().n,
    3,
  );
});
