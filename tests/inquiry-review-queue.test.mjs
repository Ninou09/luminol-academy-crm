import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

// Native SQLite fixture and actual aggregate; no CRM data or network.
process.env.VERCEL = "1";
const { withDatabase } = await import("../server/db.mjs");
const { inquiryReviewQueue } = await import("../server/n8n-intake.mjs");

test("pending inquiry review buckets are exhaustive, read-only and UTC exact", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE tasks(id INTEGER PRIMARY KEY, status TEXT, due_at TEXT);
    CREATE TABLE incoming_inquiries(id INTEGER PRIMARY KEY, status TEXT, task_id INTEGER);
    INSERT INTO tasks VALUES
      (1,'Open','2026-12-28T13:00:00.000Z'),
      (2,'Open','2026-12-28T12:59:59.999Z'),
      (3,'Open','2026-12-28T13:00:00.001Z'),
      (4,'Done','2026-12-28T12:00:00.000Z'),
      (5,'Open','malformed'),
      (6,'Open','2026-12-28T14:00:00.000+01:00'),
      (7,'Open','2026-02-31T12:00:00.000Z'),
      (8,'Open',NULL),
      (9,'Open','2026-12-29T12:00:00.000Z'),
      (10,'Open','2026-12-27T12:00:00.000Z');
    INSERT INTO incoming_inquiries VALUES
      (1,'Pending',1),(2,'Pending',2),(3,'Pending',3),(4,'Pending',4),
      (5,'Pending',5),(6,'Pending',6),(7,'Pending',7),(8,'Pending',8),
      (9,'Pending',NULL),(10,'Pending',99),
      (11,'Converted',9),(12,'Dismissed',10);
  `);
  const original = process.env.TZ;
  t.after(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  const snapshot = (now) => ({ ...withDatabase(db, () => inquiryReviewQueue(now)) });
  const changes = () => db.prepare("SELECT total_changes() n").get().n;
  const before = changes();
  assert.throws(() => snapshot("invalid"), /Invalid inquiry review snapshot time/);
  assert.throws(() => snapshot("2026-12-28T14:00:00.000+01:00"), /Invalid inquiry review snapshot time/);
  for (const zone of ["UTC", "Africa/Algiers", "America/Los_Angeles", "Asia/Kolkata"]) {
    process.env.TZ = zone;
    assert.deepEqual(snapshot("2026-12-28T13:00:00.000Z"), {
      pending: 10, due: 2, scheduled: 1, needsReconciliation: 7,
    });
    assert.deepEqual(snapshot("2026-12-28T13:00:00.001Z"), {
      pending: 10, due: 3, scheduled: 0, needsReconciliation: 7,
    });
    assert.deepEqual(snapshot("2026-12-28T12:59:59.998Z"), {
      pending: 10, due: 0, scheduled: 3, needsReconciliation: 7,
    });
  }
  assert.equal(changes(), before);
  db.exec("UPDATE incoming_inquiries SET status='Converted' WHERE status='Pending'");
  assert.deepEqual(snapshot("2026-12-28T13:00:00.000Z"), {
    pending: 0, due: 0, scheduled: 0, needsReconciliation: 0,
  });
});
