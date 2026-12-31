/**
 * Isolated SQLite fixture outbox. Explicitly enabled against an empty or
 * dedicated synthetic database; no application import, migration scanner,
 * provider, credentials, actual access, or delivery mechanism.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  constructSyntheticOwnerAccessDecision,
  isOwnerAccessCommandV1Fixture,
  isSyntheticOwnerAccessAuditHistory,
} from "./synthetic-owner-access-decision.mjs";

const scope = "SYNTHETIC_ONLY";
const notSent = "NOT_SENT";
const inert = { liveDispatchEligible: false, liveAccessGranted: false };
const review = (reason) => ({ kind: "review", reason, ...inert });
const exact = (v, keys) =>
  v !== null &&
  typeof v === "object" &&
  (Object.getPrototypeOf(v) === Object.prototype ||
    Object.getPrototypeOf(v) === null) &&
  Reflect.ownKeys(v).length === keys.length &&
  keys.every((key) => Object.hasOwn(v, key));
const commandId = (v) =>
  typeof v === "string" &&
  /^crm:access-decision:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    v,
  );
const iso = (v) =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
const receiptId = (id) =>
  "synthetic:owner-access-outbox:" + id.slice("crm:access-decision:".length);
const hash = (bytes) =>
  createHash("sha256").update(bytes, "utf8").digest("hex");
// Stable bytes for the validated JSON fixtures only (not a signing format).
function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object")
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ":" + canonical(value[key]))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
const integrityError = () =>
  new Error("Synthetic owner access outbox integrity check failed.");
function transaction(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = fn();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
function schema(db) {
  return JSON.stringify(
    db
      .prepare(
        "SELECT name,type,tbl_name,sql FROM main.sqlite_schema ORDER BY name",
      )
      .all(),
  );
}
function expectedSchema(migration) {
  const reference = new DatabaseSync(":memory:");
  try {
    reference.exec(migration);
    return schema(reference);
  } finally {
    reference.close();
  }
}
function ensureDedicated(db, expected) {
  if (
    schema(db) !== expected ||
    db.prepare("PRAGMA foreign_keys").get().foreign_keys !== 1 ||
    db.prepare("PRAGMA recursive_triggers").get().recursive_triggers !== 1 ||
    !isDeepStrictEqual(
      {
        ...db
          .prepare(
            "SELECT singleton,scope,schema_version FROM main.synthetic_owner_outbox_meta",
          )
          .get(),
      },
      { singleton: 1, scope, schema_version: 1 },
    )
  )
    throw integrityError();
}
function parseCanonical(bytes, digest) {
  if (typeof bytes !== "string" || hash(bytes) !== digest)
    throw integrityError();
  let parsed;
  try {
    parsed = JSON.parse(bytes);
  } catch {
    throw integrityError();
  }
  if (canonical(parsed) !== bytes) throw integrityError();
  return parsed;
}
function readRows(db) {
  const records = db
    .prepare(
      `SELECT a.*,o.command_id AS outbox_command_id,o.scope,o.payload_json,o.payload_sha256,o.receipt_id,o.enqueued_at,o.delivery_state
    FROM main.synthetic_owner_access_audit a LEFT JOIN main.synthetic_owner_access_outbox o ON o.command_id=a.command_id ORDER BY ordinal`,
    )
    .all();
  if (
    db
      .prepare("SELECT COUNT(*) AS n FROM main.synthetic_owner_access_outbox")
      .get().n !== records.length
  )
    throw integrityError();
  const checked = records.map((row, i) => {
    const audit = parseCanonical(row.audit_json, row.audit_sha256);
    const command = parseCanonical(row.payload_json, row.payload_sha256);
    if (
      row.ordinal !== i + 1 ||
      row.scope !== scope ||
      audit?.scope !== scope ||
      audit?.provenance !== "synthetic" ||
      !isOwnerAccessCommandV1Fixture(command) ||
      !isDeepStrictEqual(audit.command, command) ||
      row.command_id !== command.command_id ||
      row.outbox_command_id !== command.command_id ||
      row.owner_decision_ref !== command.owner_decision_ref ||
      row.evidence_ref !== (command.evidence_ref ?? null) ||
      row.learner_id !== command.learner_id ||
      row.enrollment_ref !== command.enrollment_ref ||
      row.course_ref !== command.course_ref ||
      row.cohort_ref !== command.cohort_ref ||
      row.decision !== command.decision ||
      row.version !== command.version ||
      row.decided_at !== command.decided_at ||
      row.receipt_id !== receiptId(command.command_id) ||
      row.delivery_state !== notSent ||
      !iso(row.enqueued_at) ||
      row.enqueued_at < command.decided_at ||
      (command.decision === "GRANT_PAID" &&
        (!iso(audit.paymentEvidence?.verifiedAt) ||
          Date.parse(row.enqueued_at) -
            Date.parse(audit.paymentEvidence.verifiedAt) >
            300000))
    )
      throw integrityError();
    return {
      audit,
      receipt: {
        scope,
        receiptId: row.receipt_id,
        commandId: row.command_id,
        payloadSha256: row.payload_sha256,
        auditSha256: row.audit_sha256,
        enqueuedAt: row.enqueued_at,
        deliveryState: notSent,
        ...inert,
      },
    };
  });
  if (!isSyntheticOwnerAccessAuditHistory(checked.map((row) => row.audit)))
    throw integrityError();
  return checked;
}

export function createSyntheticOwnerAccessOutbox(db, options = {}) {
  if (
    !exact(options, ["enableSyntheticFixtures"]) ||
    options.enableSyntheticFixtures !== true
  )
    throw new Error("Synthetic owner access outbox is disabled.");
  if (!(db instanceof DatabaseSync))
    throw new Error("A dedicated SQLite fixture database is required.");
  const migration = readFileSync(
    new URL(
      "./synthetic-migrations/001-owner-access-outbox.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const expected = expectedSchema(migration);
  // busy_timeout is connection-local: set it before the very first schema
  // read, otherwise a legitimate concurrent fixture writer can fail before
  // the existing bounded wait is enabled. No schema changes precede refusal.
  db.exec("PRAGMA busy_timeout=5000;");
  const existing = schema(db);
  if (existing !== "[]" && existing !== expected)
    throw new Error("Refusing non-synthetic or incompatible database.");
  db.exec(
    "PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA synchronous=FULL;",
  );
  transaction(db, () => {
    const current = schema(db);
    if (current === "[]") db.exec(migration);
    else if (current !== expected) throw integrityError();
    ensureDedicated(db, expected);
    readRows(db);
  });
  const checked = (fn) =>
    transaction(db, () => {
      ensureDedicated(db, expected);
      return fn(readRows(db));
    });
  return Object.freeze({
    // Caller never supplies history or trusted evidence state: all historical
    // audit records come from the dedicated DB inside the write lock. Current
    // authority/evidence inputs are still hypothetical fixtures.
    enqueue(input) {
      const keys = [
        "scope",
        "asOfMs",
        "owner",
        "association",
        "mapping",
        "request",
        "paymentEvidence",
      ];
      if (
        !exact(input, keys) ||
        input.scope !== scope ||
        !Number.isSafeInteger(input.asOfMs) ||
        input.asOfMs <= 0 ||
        input.asOfMs > 253402300799999
      )
        return review("invalid-input");
      return checked((rows) => {
        const result = constructSyntheticOwnerAccessDecision({
          ...input,
          historyComplete: true,
          history: rows.map((row) => row.audit),
        });
        if (result.kind === "review") return result;
        if (result.kind === "fixture-replayed") {
          const prior = rows.find(
            (row) => row.receipt.commandId === result.audit.command.command_id,
          );
          if (!prior) throw integrityError();
          return { kind: "fixture-replayed", receipt: prior.receipt, ...inert };
        }
        if (
          result.kind !== "fixture-accepted" ||
          result.liveAccessGranted !== false ||
          result.liveDispatchEligible !== false
        )
          throw integrityError();
        const c = result.fixtureCommand;
        const auditBytes = canonical(result.audit),
          payload = canonical(c);
        const auditHash = hash(auditBytes),
          payloadHash = hash(payload);
        const id = receiptId(c.command_id),
          enqueuedAt = new Date(input.asOfMs).toISOString();
        db.prepare(
          `INSERT INTO main.synthetic_owner_access_audit
          (ordinal,command_id,owner_decision_ref,evidence_ref,learner_id,enrollment_ref,course_ref,cohort_ref,decision,version,decided_at,audit_json,audit_sha256)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          rows.length + 1,
          c.command_id,
          c.owner_decision_ref,
          c.evidence_ref ?? null,
          c.learner_id,
          c.enrollment_ref,
          c.course_ref,
          c.cohort_ref,
          c.decision,
          c.version,
          c.decided_at,
          auditBytes,
          auditHash,
        );
        db.prepare(
          `INSERT INTO main.synthetic_owner_access_outbox
          (command_id,scope,payload_json,payload_sha256,receipt_id,enqueued_at,delivery_state)
          VALUES (?,?,?,?,?,?,?)`,
        ).run(
          c.command_id,
          scope,
          payload,
          payloadHash,
          id,
          enqueuedAt,
          notSent,
        );
        const inserted = readRows(db).at(-1);
        if (!inserted || inserted.receipt.commandId !== c.command_id)
          throw integrityError();
        return {
          kind: "fixture-enqueued",
          receipt: inserted.receipt,
          ...inert,
        };
      });
    },
    getReceipt(id) {
      if (!commandId(id)) return null;
      return checked(
        (rows) =>
          rows.find((row) => row.receipt.commandId === id)?.receipt ?? null,
      );
    },
    // Compare an untrusted fixture acknowledgment to the separately selected
    // immutable local command. Matching bytes are not authentication, transport
    // or delivery proof; neither receipt nor history is altered.
    verifyFixtureAcknowledgment(expectedCommandId, acknowledgment) {
      if (
        !commandId(expectedCommandId) ||
        !exact(acknowledgment, [
          "kind",
          "contract_version",
          "scope",
          "command_id",
          "payload_sha256",
          "liveApplyEligible",
        ]) ||
        !["ACCEPT", "REPLAY"].includes(acknowledgment.kind) ||
        acknowledgment.contract_version !== 1 ||
        acknowledgment.scope !== "ACCOUNT_ADMINISTRATION_ONLY" ||
        !commandId(acknowledgment.command_id) ||
        typeof acknowledgment.payload_sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(acknowledgment.payload_sha256) ||
        acknowledgment.liveApplyEligible !== false
      )
        return review("invalid-acknowledgment");
      if (acknowledgment.command_id !== expectedCommandId)
        return review("acknowledgment-conflict");
      return checked((rows) => {
        const row = rows.find(
          (entry) => entry.receipt.commandId === expectedCommandId,
        );
        if (!row) return review("unknown-command");
        if (row.receipt.payloadSha256 !== acknowledgment.payload_sha256)
          return review("acknowledgment-conflict");
        return {
          kind: "fixture-acknowledgment-matched",
          acknowledgmentKind: acknowledgment.kind,
          receipt: row.receipt,
          ...inert,
        };
      });
    },
  });
}
