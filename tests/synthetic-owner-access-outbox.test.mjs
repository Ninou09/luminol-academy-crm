import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { test } from "node:test";
import { createSyntheticOwnerAccessOutbox as open } from "../server/synthetic-owner-access-outbox.mjs";
const enable = { enableSyntheticFixtures: true };
const NOW = Date.parse("2026-12-27T14:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const uuid = (n) =>
  "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
const cuid = (c) => "c" + c.repeat(24);
const crm = (kind, c) => `crm-${kind}-${c.repeat(32)}`;
const binding = {
  learnerId: cuid("a"),
  courseId: cuid("b"),
  cohortId: cuid("c"),
  enrollmentId: cuid("d"),
  crmContactReference: crm("contact", "a"),
  crmCourseReference: crm("course", "b"),
  crmCohortReference: crm("cohort", "c"),
  crmEnrollmentReference: crm("enrollment", "d"),
};
function fixture({
  id = 1,
  version = 1,
  decision = "GRANT_FREE",
  at = NOW,
  binding: selected = binding,
} = {}) {
  return {
    scope: "SYNTHETIC_ONLY",
    asOfMs: at,
    owner: {
      role: "admin",
      actorId: 7,
      configuredOwnerId: 7,
      boundOwnerId: 7,
      active: true,
    },
    association: {
      learnerId: selected.learnerId,
      crmContactReference: selected.crmContactReference,
      confirmedBy: 7,
      confirmedAt: iso(NOW - 3600000),
      everReviewed: true,
      registered: true,
      deleted: false,
      contactCurrent: true,
    },
    mapping: {
      status: "OWNER_CONFIRMED",
      confirmedBy: 7,
      confirmedAt: iso(NOW - 1800000),
      binding: { ...selected },
      enrollmentCurrent: true,
    },
    request: {
      commandId: "crm:access-decision:" + uuid(id),
      ownerDecisionRef: uuid(id + 1000),
      decision,
      version,
      decidedAt: iso(at),
      binding: { ...selected },
      confirmation: "CONFIRM_EXACT_ACCESS_DECISION",
    },
    paymentEvidence:
      decision === "GRANT_PAID"
        ? {
            scope: "SYNTHETIC_ONLY",
            provenance: "SYNTHETIC_INDEPENDENT_ATTESTATION",
            reference: uuid(id + 2000),
            binding: { ...selected },
            tuitionObligationReference: "crm:tuition:fixture",
            termsVersion: "approved:v1",
            status: "FULLY_RECONCILED",
            financialStatus: "NO_REFUND_OR_DISPUTE_CONFIRMED",
            verifiedAt: iso(at - 1000),
          }
        : null,
  };
}
const digest = (v) => createHash("sha256").update(v, "utf8").digest("hex");
const tables = (db) =>
  db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
    .all()
    .map((row) => row.name);
const counts = (db) =>
  ["synthetic_owner_access_audit", "synthetic_owner_access_outbox"].map(
    (name) => db.prepare(`SELECT COUNT(*) n FROM ${name}`).get().n,
  );
function memory(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  return db;
}
function disk(t) {
  const directory = mkdtempSync(join(tmpdir(), "synthetic-owner-outbox-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "fixture.sqlite");
}
function accepted(result) {
  assert.equal(result.kind, "fixture-enqueued", JSON.stringify(result));
  assert.equal(result.liveDispatchEligible, false);
  assert.equal(result.liveAccessGranted, false);
  assert.equal(result.receipt.deliveryState, "NOT_SENT");
  assert.equal(result.receipt.liveDispatchEligible, false);
  assert.equal(result.receipt.liveAccessGranted, false);
  assert.equal(result.fixtureCommand, undefined);
  assert.equal(result.receipt.payload, undefined);
  return result.receipt;
}
// Exact Portal synthetic ACK shape, derived from strict validated fixture bytes.
function acknowledgment(receipt, kind = "ACCEPT") {
  return {
    kind,
    contract_version: 1,
    scope: "ACCOUNT_ADMINISTRATION_ONLY",
    command_id: receipt.commandId,
    payload_sha256: receipt.payloadSha256,
    liveApplyEligible: false,
  };
}
function matched(result, receipt, kind) {
  assert.deepEqual(result, {
    kind: "fixture-acknowledgment-matched",
    acknowledgmentKind: kind,
    receipt,
    liveDispatchEligible: false,
    liveAccessGranted: false,
  });
  assert.equal(result.receipt.deliveryState, "NOT_SENT");
  assert.equal(result.fixtureCommand, undefined);
}
function rejected(result, reason) {
  assert.equal(result.kind, "review", JSON.stringify(result));
  if (reason) assert.equal(result.reason, reason);
  assert.equal(result.liveDispatchEligible, false);
  assert.equal(result.liveAccessGranted, false);
  assert.equal(result.receipt, undefined);
}
test("disabled by default, refuses unrelated database, migration is outside live scanner", (t) => {
  const db = memory(t);
  for (const options of [
    undefined,
    {},
    { enableSyntheticFixtures: false },
    { enableSyntheticFixtures: 1 },
  ]) {
    assert.throws(() => open(db, options), /disabled/);
    assert.deepEqual(tables(db), []);
  }
  db.exec(
    "CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (7)",
  );
  assert.throws(() => open(db, enable), /non-synthetic/);
  assert.deepEqual(tables(db), ["users"]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM users").get().n, 1);
  assert.equal(
    readdirSync(new URL("../server/migrations/", import.meta.url)).some(
      (name) => name.includes("outbox"),
    ),
    false,
  );
});
test("atomic enqueue stores exact canonical payload/audit and durable local receipt after reopen", (t) => {
  const file = disk(t),
    f = fixture({ decision: "GRANT_PAID" });
  let db = new DatabaseSync(file),
    receipt;
  try {
    const repo = open(db, enable);
    receipt = accepted(repo.enqueue(f));
    assert.deepEqual(counts(db), [1, 1]);
    const row = db
      .prepare(
        "SELECT a.audit_json,o.payload_json FROM synthetic_owner_access_audit a JOIN synthetic_owner_access_outbox o USING (command_id)",
      )
      .get();
    assert.equal(receipt.receiptId, "synthetic:owner-access-outbox:" + uuid(1));
    assert.equal(receipt.payloadSha256, digest(row.payload_json));
    assert.equal(receipt.auditSha256, digest(row.audit_json));
    assert.equal(receipt.enqueuedAt, iso(NOW));
    const payload = JSON.parse(row.payload_json);
    assert.equal(payload.command_id, f.request.commandId);
    assert.equal(payload.evidence_ref, f.paymentEvidence.reference);
    assert.deepEqual(payload, JSON.parse(row.audit_json).command);
    assert.equal(row.payload_json.includes(binding.crmContactReference), false);
    assert.equal(row.payload_json.includes("crm:tuition:fixture"), false);
    assert.deepEqual(repo.getReceipt(f.request.commandId), receipt);
  } finally {
    db.close();
  }
  db = new DatabaseSync(file);
  try {
    const repo = open(db, enable);
    assert.deepEqual(repo.getReceipt(f.request.commandId), receipt);
    matched(repo.verifyFixtureAcknowledgment(f.request.commandId, acknowledgment(receipt, "REPLAY")), receipt, "REPLAY");
    assert.equal(repo.getReceipt("bad-id"), null);
    assert.equal(repo.getReceipt("crm:access-decision:" + uuid(100)), null);
    const replay = repo.enqueue({ ...f, asOfMs: NOW + 600000 });
    assert.equal(replay.kind, "fixture-replayed");
    assert.deepEqual(replay.receipt, receipt);
    assert.equal(replay.fixtureCommand, undefined);
    assert.deepEqual(counts(db), [1, 1]);
  } finally {
    db.close();
  }
});
test("strict synthetic acknowledgments bind separately selected immutable command and exact payload only", (t) => {
  const db = memory(t), repo = open(db, enable);
  const f = fixture(), grant = accepted(repo.enqueue(f));
  // Cross-repository canonical vector for the strict GRANT_FREE fixture.
  assert.equal(grant.payloadSha256, "80ba1e34688ee68ad6daae0fdc58626d02b87bf26662ebadac63571292636e76");
  const verify = (ack, id = grant.commandId) => repo.verifyFixtureAcknowledgment(id, ack);
  const accept = acknowledgment(grant);
  matched(verify(accept), grant, "ACCEPT");
  matched(verify(acknowledgment(grant, "REPLAY")), grant, "REPLAY");
  matched(verify(Object.fromEntries(Object.entries(accept).reverse())), grant, "ACCEPT");
  for (const bad of [
    null,
    {},
    [accept],
    { ...accept, kind: "REJECT" },
    { ...accept, contract_version: 2 },
    { ...accept, scope: "OTHER" },
    { ...accept, command_id: "wrong" },
    { ...accept, payload_sha256: "A".repeat(64) },
    { ...accept, liveApplyEligible: true },
    { ...accept, extra: "unexpected" },
    Object.create(accept),
  ]) rejected(verify(bad), "invalid-acknowledgment");
  rejected(verify(accept, "wrong"), "invalid-acknowledgment");
  rejected(verify({ ...accept, payload_sha256: "a".repeat(64) }), "acknowledgment-conflict");
  const unknown = "crm:access-decision:" + uuid(999);
  rejected(verify({ ...accept, command_id: unknown }, unknown), "unknown-command");

  const revoke = accepted(repo.enqueue(fixture({ id: 2, version: 2, decision: "REVOKE", at: NOW + 1000 })));
  // A valid ACK for another command cannot satisfy this expected command.
  rejected(verify(acknowledgment(revoke)), "acknowledgment-conflict");
  rejected(verify({ ...accept, payload_sha256: revoke.payloadSha256 }), "acknowledgment-conflict");
  matched(verify(acknowledgment(revoke), revoke.commandId), revoke, "ACCEPT");
  // An exact historical comparison is still read-only after terminal revoke.
  matched(verify(acknowledgment(grant, "REPLAY")), grant, "REPLAY");
  assert.deepEqual(repo.getReceipt(grant.commandId), grant);
  assert.deepEqual(repo.getReceipt(revoke.commandId), revoke);
  assert.deepEqual(counts(db), [2, 2]);
  assert.deepEqual(db.prepare("SELECT DISTINCT delivery_state FROM synthetic_owner_access_outbox").all().map(row => row.delivery_state), ["NOT_SENT"]);
});
test("same canonical command is idempotent and conflicts leave existing rows/receipt untouched", (t) => {
  const db = memory(t),
    repo = open(db, enable);
  const f = fixture(),
    receipt = accepted(repo.enqueue(f));
  const reordered = structuredClone(f);
  reordered.request.binding = Object.fromEntries(
    Object.entries(reordered.request.binding).reverse(),
  );
  assert.equal(repo.enqueue(reordered).kind, "fixture-replayed");
  const conflict = structuredClone(f);
  conflict.request.ownerDecisionRef = uuid(999);
  rejected(repo.enqueue(conflict), "command-conflict");
  rejected(repo.enqueue(fixture({ id: 2, version: 3 })), "version-conflict");
  const v2 = fixture({ id: 2, version: 2 });
  v2.request.ownerDecisionRef = f.request.ownerDecisionRef;
  rejected(repo.enqueue(v2), "duplicate-reference");
  assert.deepEqual(repo.getReceipt(f.request.commandId), receipt);
  assert.deepEqual(counts(db), [1, 1]);
  rejected(
    repo.enqueue({
      ...fixture({ id: 3, version: 2 }),
      history: [],
      historyComplete: true,
    }),
    "invalid-input",
  );
  const admin = fixture({ id: 3, version: 2 });
  admin.owner.actorId = 8;
  rejected(repo.enqueue(admin), "unverified-owner");
  rejected(
    repo.enqueue({ ...fixture({ id: 3, version: 2 }), scope: "LIVE" }),
    "invalid-input",
  );
});
test("paid evidence reuse and immutable mapping conflict fail across separate connections", (t) => {
  const file = disk(t),
    a = new DatabaseSync(file),
    b = new DatabaseSync(file);
  try {
    const first = open(a, enable),
      second = open(b, enable);
    const paid = fixture({ decision: "GRANT_PAID" });
    accepted(first.enqueue(paid));
    const other = fixture({
      id: 2,
      decision: "GRANT_PAID",
      binding: {
        ...binding,
        enrollmentId: cuid("e"),
        crmEnrollmentReference: crm("enrollment", "e"),
      },
    });
    other.paymentEvidence.reference = paid.paymentEvidence.reference;
    rejected(second.enqueue(other), "duplicate-reference");
    const moved = fixture({
      id: 3,
      version: 2,
      binding: {
        ...binding,
        cohortId: cuid("y"),
        crmCohortReference: crm("cohort", "f"),
      },
    });
    rejected(second.enqueue(moved), "binding-conflict");
    accepted(
      second.enqueue(fixture({ id: 4, version: 2, decision: "GRANT_LEGACY" })),
    );
    assert.deepEqual(counts(a), [2, 2]);
  } finally {
    a.close();
    b.close();
  }
});
test("terminal revoke persists across restart and historical replay never emits command or resurrects", (t) => {
  const file = disk(t),
    grant = fixture(),
    revoke = fixture({ id: 2, version: 2, decision: "REVOKE", at: NOW + 1 });
  revoke.association.deleted = true;
  revoke.association.contactCurrent = false;
  revoke.mapping.enrollmentCurrent = false;
  let db = new DatabaseSync(file),
    oldReceipt;
  try {
    const repo = open(db, enable);
    oldReceipt = accepted(repo.enqueue(grant));
    accepted(repo.enqueue(revoke));
  } finally {
    db.close();
  }
  db = new DatabaseSync(file);
  try {
    const repo = open(db, enable);
    for (const decision of [
      "GRANT_PAID",
      "GRANT_FREE",
      "GRANT_LEGACY",
      "REVOKE",
    ])
      rejected(
        repo.enqueue(fixture({ id: 3, version: 3, decision, at: NOW + 2 })),
        "terminal-revoke",
      );
    const retry = structuredClone(grant);
    retry.asOfMs = NOW + 2;
    retry.association.deleted = true;
    retry.association.contactCurrent = false;
    const replay = repo.enqueue(retry);
    assert.equal(replay.kind, "fixture-replayed");
    assert.deepEqual(replay.receipt, oldReceipt);
    assert.deepEqual(counts(db), [2, 2]);
  } finally {
    db.close();
  }
});
test("version-one revoke is a durable cancellation tombstone", (t) => {
  const db = memory(t),
    repo = open(db, enable),
    revoke = fixture({ decision: "REVOKE" });
  revoke.association.deleted = true;
  revoke.association.contactCurrent = false;
  revoke.mapping.enrollmentCurrent = false;
  accepted(repo.enqueue(revoke));
  rejected(
    repo.enqueue(fixture({ id: 2, version: 2, at: NOW + 1 })),
    "terminal-revoke",
  );
  assert.deepEqual(counts(db), [1, 1]);
});
test("outbox insert failure rolls back ledger and receipt atomically; same command can retry", (t) => {
  const db = memory(t),
    repo = open(db, enable),
    f = fixture();
  db.exec(
    "CREATE TEMP TRIGGER fail_outbox BEFORE INSERT ON main.synthetic_owner_access_outbox BEGIN SELECT RAISE(ABORT,'synthetic injected failure'); END",
  );
  assert.throws(() => repo.enqueue(f), /synthetic injected failure/);
  assert.deepEqual(counts(db), [0, 0]);
  assert.equal(repo.getReceipt(f.request.commandId), null);
  db.exec("DROP TRIGGER temp.fail_outbox");
  accepted(repo.enqueue(f));
  assert.deepEqual(counts(db), [1, 1]);
});
test("SQL itself prevents alteration, deletion, replacement, version gaps and delivery transition", (t) => {
  const db = memory(t),
    repo = open(db, enable),
    revoke = fixture({ decision: "REVOKE" });
  accepted(repo.enqueue(revoke));
  for (const sql of [
    "UPDATE synthetic_owner_access_audit SET version=2",
    "DELETE FROM synthetic_owner_access_audit",
    "UPDATE synthetic_owner_access_outbox SET delivery_state='DELIVERED'",
    "DELETE FROM synthetic_owner_access_outbox",
    "INSERT OR REPLACE INTO synthetic_owner_access_outbox SELECT * FROM synthetic_owner_access_outbox",
    "INSERT OR REPLACE INTO synthetic_owner_outbox_meta VALUES(1,'SYNTHETIC_ONLY',1)",
  ])
    assert.throws(() => db.exec(sql), /Immutable/);
  const row = db.prepare("SELECT * FROM synthetic_owner_access_audit").get(),
    audit = JSON.parse(row.audit_json);
  for (const version of [2, 3]) {
    audit.command = {
      ...audit.command,
      command_id: "crm:access-decision:" + uuid(2),
      owner_decision_ref: uuid(1002),
      decision: "GRANT_FREE",
      version,
    };
    const bytes = JSON.stringify(audit);
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO synthetic_owner_access_audit
      (ordinal,command_id,owner_decision_ref,evidence_ref,learner_id,enrollment_ref,course_ref,cohort_ref,decision,version,decided_at,audit_json,audit_sha256)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            2,
            audit.command.command_id,
            audit.command.owner_decision_ref,
            null,
            row.learner_id,
            row.enrollment_ref,
            row.course_ref,
            row.cohort_ref,
            "GRANT_FREE",
            version,
            row.decided_at,
            bytes,
            digest(bytes),
          ),
      /Invalid synthetic owner decision stream/,
    );
  }
  assert.deepEqual(counts(db), [1, 1]);
  assert.equal(
    repo.getReceipt(revoke.request.commandId).deliveryState,
    "NOT_SENT",
  );
});
test("mutually constrained ledger/outbox cannot commit a decision alone", (t) => {
  const db = memory(t),
    repo = open(db, enable);
  accepted(repo.enqueue(fixture()));
  const row = db.prepare("SELECT * FROM synthetic_owner_access_audit").get(),
    audit = JSON.parse(row.audit_json);
  for (const [version, expected] of [
    [3, /Invalid synthetic owner decision stream/],
    [2, /FOREIGN KEY constraint failed/],
  ]) {
    audit.command = {
      ...audit.command,
      command_id: "crm:access-decision:" + uuid(2),
      owner_decision_ref: uuid(1002),
      decision: "GRANT_FREE",
      version,
    };
    const bytes = JSON.stringify(audit);
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO synthetic_owner_access_audit
      (ordinal,command_id,owner_decision_ref,evidence_ref,learner_id,enrollment_ref,course_ref,cohort_ref,decision,version,decided_at,audit_json,audit_sha256)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            2,
            audit.command.command_id,
            audit.command.owner_decision_ref,
            null,
            row.learner_id,
            row.enrollment_ref,
            row.course_ref,
            row.cohort_ref,
            "GRANT_FREE",
            version,
            row.decided_at,
            bytes,
            digest(bytes),
          ),
      expected,
    );
  }
  assert.deepEqual(counts(db), [1, 1]);
});
test("schema or canonical payload corruption fails closed instead of returning a receipt", (t) => {
  const db = memory(t),
    repo = open(db, enable),
    f = fixture();
  const receipt = accepted(repo.enqueue(f));
  const ack = acknowledgment(receipt);
  const trigger = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE name='synthetic_owner_access_outbox_no_update'",
    )
    .get().sql;
  db.exec("DROP TRIGGER synthetic_owner_access_outbox_no_update");
  assert.throws(() => repo.getReceipt(f.request.commandId), /integrity/);
  assert.throws(() => open(db, enable), /incompatible/);
  db.exec(
    "UPDATE synthetic_owner_access_outbox SET payload_sha256='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'",
  );
  db.exec(trigger);
  assert.throws(() => repo.getReceipt(f.request.commandId), /integrity/);
  assert.throws(() => repo.verifyFixtureAcknowledgment(f.request.commandId, ack), /integrity/);
  assert.throws(() => open(db, enable), /integrity/);
});
test(
  "simultaneous independent writers enqueue an identical command once",
  { timeout: 10000 },
  async (t) => {
    const file = disk(t),
      init = new DatabaseSync(file);
    open(init, enable);
    init.close();
    const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    const moduleUrl = new URL(
      "../server/synthetic-owner-access-outbox.mjs",
      import.meta.url,
    ).href;
    const workerSource = `
    const {parentPort,workerData}=require("node:worker_threads");
    const {DatabaseSync}=require("node:sqlite");
    (async()=>{
      const {createSyntheticOwnerAccessOutbox}=await import(workerData.moduleUrl);
      const db=new DatabaseSync(workerData.file);
      let result;
      try {
        const repository=createSyntheticOwnerAccessOutbox(db,{enableSyntheticFixtures:true});
        const barrier=new Int32Array(workerData.barrier);
        Atomics.add(barrier,0,1); Atomics.notify(barrier,0);
        while(Atomics.load(barrier,0)<2) {
          if(Atomics.wait(barrier,0,1,4000)==="timed-out") throw Error("synthetic concurrency barrier timeout");
        }
        result=repository.enqueue(workerData.input);
      } finally { db.close(); }
      parentPort.postMessage(result);
    })().catch(error=>{throw error});
  `;
    const jobs = Array.from(
      { length: 2 },
      () =>
        new Promise((resolve, reject) => {
          const worker = new Worker(workerSource, {
            eval: true,
            workerData: { moduleUrl, file, barrier, input: fixture() },
          });
          t.after(() => worker.terminate());
          worker.once("message", resolve);
          worker.once("error", reject);
        }),
    );
    const results = await Promise.all(jobs);
    assert.deepEqual(results.map((r) => r.kind).sort(), [
      "fixture-enqueued",
      "fixture-replayed",
    ]);
    assert.deepEqual(results[0].receipt, results[1].receipt);
    const db = new DatabaseSync(file);
    try {
      const repo = open(db, enable);
      assert.deepEqual(counts(db), [1, 1]);
      assert.deepEqual(
        repo.getReceipt(fixture().request.commandId),
        results[0].receipt,
      );
    } finally {
      db.close();
    }
  },
);

test(
  "synthetic outbox initialization waits for a briefly locked dedicated schema",
  { timeout: 10000 },
  async (t) => {
    const file = disk(t);
    const holder = new DatabaseSync(file);
    open(holder, enable);
    holder.exec("PRAGMA journal_mode=DELETE");
    const moduleUrl = new URL(
      "../server/synthetic-owner-access-outbox.mjs",
      import.meta.url,
    ).href;
    const worker = new Worker(
      `
    const {parentPort,workerData}=require("node:worker_threads");
    const {DatabaseSync}=require("node:sqlite");
    (async()=>{
      const {createSyntheticOwnerAccessOutbox}=await import(workerData.moduleUrl);
      const db=new DatabaseSync(workerData.file);
      parentPort.postMessage({kind:"ready"});
      parentPort.once("message",()=>{
        parentPort.postMessage({kind:"opening"});
        try {
          const repository=createSyntheticOwnerAccessOutbox(db,{enableSyntheticFixtures:true});
          const result=repository.enqueue(workerData.input);
          parentPort.postMessage({kind:"result",result});
        } catch(e) {
          parentPort.postMessage({kind:"failure",error:e.message,code:e.code});
        } finally {db.close();}
      });
    })().catch(error=>{throw error});
  `,
      { eval: true, workerData: { moduleUrl, file, input: fixture() } },
    );
    const messages = [];
    let workerError;
    worker.on("message", (m) => messages.push(m));
    worker.on("error", (e) => (workerError = e));
    async function waitFor(kind) {
      const until = Date.now() + 7000;
      while (Date.now() < until) {
        if (workerError) throw workerError;
        const message = messages.find((m) => kind.includes(m.kind));
        if (message) return message;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw Error("synthetic schema lock fixture timeout");
    }
    let locked = false;
    try {
      await waitFor(["ready"]);
      holder.exec("BEGIN EXCLUSIVE");
      locked = true;
      worker.postMessage("open");
      await waitFor(["opening"]);
      // The competing connection must begin while our exclusive lock is held.
      // Wait long enough for the old immediate schema read to reproduce SQLITE_BUSY.
      await new Promise((r) => setTimeout(r, 1000));
      holder.exec("COMMIT");
      locked = false;
      const message = await waitFor(["result", "failure"]);
      assert.equal(message.kind, "result", message.error);
      assert.equal(message.result.kind, "fixture-enqueued");
      assert.deepEqual(counts(holder), [1, 1]);
    } finally {
      if (locked) holder.exec("ROLLBACK");
      holder.close();
      await worker.terminate();
    }
  },
);
