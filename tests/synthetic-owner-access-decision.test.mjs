import assert from "node:assert/strict";
import { test } from "node:test";
import {
  constructSyntheticOwnerAccessDecision as construct,
  isOwnerAccessCommandV1Fixture as validWire,
} from "../server/synthetic-owner-access-decision.mjs";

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
  decision = "GRANT_FREE",
  version = 1,
  selectedBinding = binding,
  history = [],
  at = NOW,
} = {}) {
  const request = {
    commandId: "crm:access-decision:" + uuid(id),
    ownerDecisionRef: uuid(id + 1000),
    decision,
    version,
    decidedAt: iso(at),
    binding: { ...selectedBinding },
    confirmation: "CONFIRM_EXACT_ACCESS_DECISION",
  };
  return {
    scope: "SYNTHETIC_ONLY",
    asOfMs: at,
    historyComplete: true,
    history: structuredClone(history),
    owner: {
      role: "admin",
      actorId: 7,
      configuredOwnerId: 7,
      boundOwnerId: 7,
      active: true,
    },
    association: {
      learnerId: selectedBinding.learnerId,
      crmContactReference: selectedBinding.crmContactReference,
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
      binding: { ...selectedBinding },
      enrollmentCurrent: true,
    },
    request,
    paymentEvidence:
      decision === "GRANT_PAID"
        ? {
            scope: "SYNTHETIC_ONLY",
            provenance: "SYNTHETIC_INDEPENDENT_ATTESTATION",
            reference: uuid(id + 2000),
            binding: { ...selectedBinding },
            tuitionObligationReference: "crm:tuition:fixture",
            termsVersion: "approved:v1",
            status: "FULLY_RECONCILED",
            financialStatus: "NO_REFUND_OR_DISPUTE_CONFIRMED",
            verifiedAt: iso(at - 1000),
          }
        : null,
  };
}
const accept = (f) => {
  const result = construct(f);
  assert.equal(result.kind, "fixture-accepted", JSON.stringify(result));
  assert.equal(result.liveDispatchEligible, false);
  assert.equal(result.liveAccessGranted, false);
  return result;
};
const reject = (f, reason) => {
  const result = construct(f);
  assert.equal(result.kind, "review", JSON.stringify(result));
  if (reason) assert.equal(result.reason, reason);
  assert.equal(result.liveDispatchEligible, false);
  assert.equal(result.liveAccessGranted, false);
  assert.equal(result.fixtureCommand, undefined);
  assert.equal(result.history, undefined);
};
test("constructs exact minimal v1 wire fixture; owner and CRM/payment data stay audit-only", () => {
  const f = fixture({ decision: "GRANT_PAID" });
  const result = accept(f);
  assert.deepEqual(result.fixtureCommand, {
    contract_version: 1,
    command_id: f.request.commandId,
    scope: "ACCOUNT_ADMINISTRATION_ONLY",
    learner_id: binding.learnerId,
    enrollment_ref: binding.enrollmentId,
    course_ref: binding.courseId,
    cohort_ref: binding.cohortId,
    decision: "GRANT_PAID",
    version: 1,
    decided_at: iso(NOW),
    owner_decision_ref: f.request.ownerDecisionRef,
    evidence_ref: f.paymentEvidence.reference,
  });
  const text = JSON.stringify(result.fixtureCommand);
  for (const auditOnly of [
    binding.crmContactReference,
    binding.crmEnrollmentReference,
    f.paymentEvidence.tuitionObligationReference,
    f.paymentEvidence.termsVersion,
  ])
    assert.equal(text.includes(auditOnly), false);
  assert.equal(result.history.length, 1);
  assert.equal(validWire(result.fixtureCommand), true);
  assert.equal(
    validWire({
      ...result.fixtureCommand,
      crm_contact: binding.crmContactReference,
    }),
    false,
  );
  const { evidence_ref: ignored, ...withoutEvidence } = result.fixtureCommand;
  assert.equal(validWire(withoutEvidence), false);
  assert.equal(
    validWire({
      ...result.fixtureCommand,
      learner_id: result.fixtureCommand.course_ref,
    }),
    false,
  );
  assert.equal(result.history[0].ownerId, 7);
  assert.deepEqual(result.history[0].binding, binding);
  assert.deepEqual(result.history[0].paymentEvidence, f.paymentEvidence);
  assert.equal(result.history[0].provenance, "synthetic");
  assert.deepEqual(f.history, []);
  f.request.binding.learnerId = cuid("z");
  f.paymentEvidence.reference = uuid(9);
  assert.equal(result.history[0].binding.learnerId, binding.learnerId);
  assert.equal(result.history[0].paymentEvidence.reference, uuid(2001));
});
test("fails closed for missing verified top owner, ordinary admin and staff, and absent explicit confirmation", () => {
  for (const patch of [
    { role: "manager" },
    { role: "secretary" },
    { role: "instructor" },
    { actorId: 8 },
    { configuredOwnerId: null },
    { boundOwnerId: null },
    { configuredOwnerId: 8 },
    { boundOwnerId: 8 },
    { active: false },
  ]) {
    const f = fixture();
    Object.assign(f.owner, patch);
    reject(f, "unverified-owner");
  }
  const f = fixture();
  f.request.confirmation = "AUTOMATIC";
  reject(f, "invalid-request");
  reject({ ...fixture(), scope: "LIVE" }, "invalid-input");
});
test("requires explicit immutable confirmed association, exact mapping and active grant target", () => {
  for (const patch of [
    { learnerId: cuid("z") },
    { crmContactReference: crm("contact", "z") },
    { confirmedBy: 8 },
    { everReviewed: false },
    { registered: false },
  ]) {
    const f = fixture();
    Object.assign(f.association, patch);
    reject(f);
  }
  for (const field of Object.keys(binding)) {
    const f = fixture();
    f.mapping.binding[field] = field.startsWith("crm")
      ? "crm:unconfirmed"
      : cuid("y");
    reject(f);
  }
  for (const change of [
    (f) => (f.mapping.status = "AUTO_MATCHED"),
    (f) => (f.mapping.confirmedBy = 8),
    (f) => (f.mapping.enrollmentCurrent = false),
    (f) => (f.association.deleted = true),
    (f) => (f.association.contactCurrent = false),
    (f) => (f.mapping.confirmedAt = iso(NOW + 1000)),
  ]) {
    const f = fixture();
    change(f);
    reject(f);
  }
});
test("free and legacy grants have explicit separate owner decisions and no payment evidence", () => {
  for (const decision of ["GRANT_FREE", "GRANT_LEGACY"]) {
    const f = fixture({ decision });
    const result = accept(f);
    assert.equal(result.fixtureCommand.decision, decision);
    assert.equal(Object.hasOwn(result.fixtureCommand, "evidence_ref"), false);
    assert.equal(result.history[0].paymentEvidence, null);
    f.paymentEvidence = fixture({ decision: "GRANT_PAID" }).paymentEvidence;
    reject(f, "unexpected-payment-evidence");
  }
  const f = fixture();
  f.request.decision = "PAID";
  reject(f, "invalid-request");
});
test("paid command needs a separate exact fresh payment authority attestation; aggregates or synthetic arithmetic are not enough", () => {
  for (const evidence of [
    null,
    { paid: 10000, status: "paid" },
    {
      kind: "fixture-accepted",
      livePaymentEligible: false,
      coverage: "FULL_ARITHMETIC_ONLY",
    },
  ]) {
    const f = fixture({ decision: "GRANT_PAID" });
    f.paymentEvidence = evidence;
    reject(f, "unverified-payment-evidence");
  }
  for (const change of [
    (e) => (e.provenance = "VERIFIED_LIVE"),
    (e) => (e.scope = "LIVE"),
    (e) => (e.status = "PARTIAL"),
    (e) => (e.financialStatus = "REFUNDED"),
    (e) => (e.financialStatus = "DISPUTED"),
    (e) => (e.binding.enrollmentId = cuid("z")),
    (e) => (e.verifiedAt = iso(NOW - 300001)),
    (e) => (e.verifiedAt = iso(NOW + 1)),
    (e) => (e.tuitionObligationReference = ""),
    (e) => (e.termsVersion = ""),
  ]) {
    const f = fixture({ decision: "GRANT_PAID" });
    change(f.paymentEvidence);
    reject(f, "unverified-payment-evidence");
  }
  const f = fixture({ decision: "GRANT_PAID" });
  f.asOfMs = NOW + 300001;
  reject(f, "unverified-payment-evidence");
});
test("version sequence is exact and approvals can explicitly change basis before revoke", () => {
  reject(fixture({ version: 2 }), "version-conflict");
  const first = accept(fixture());
  reject(
    fixture({ id: 2, version: 1, history: first.history }),
    "version-conflict",
  );
  reject(
    fixture({ id: 2, version: 3, history: first.history }),
    "version-conflict",
  );
  const next = accept(
    fixture({
      id: 2,
      decision: "GRANT_LEGACY",
      version: 2,
      history: first.history,
      at: NOW + 1,
    }),
  );
  const paid = accept(
    fixture({
      id: 3,
      decision: "GRANT_PAID",
      version: 3,
      history: next.history,
      at: NOW + 2,
    }),
  );
  assert.deepEqual(
    paid.history.map((a) => a.command.version),
    [1, 2, 3],
  );
  reject(fixture({ id: 4, version: 4, history: paid.history, at: NOW + 1 }));
});
test("exact replay returns original audit only, no command dispatch or history mutation", () => {
  const f = fixture({ decision: "GRANT_PAID" });
  const first = accept(f);
  const retry = {
    ...structuredClone(f),
    history: first.history,
    asOfMs: NOW + 600000,
  };
  const result = construct(retry);
  assert.equal(result.kind, "fixture-replayed");
  assert.equal(result.liveDispatchEligible, false);
  assert.equal(result.liveAccessGranted, false);
  assert.equal(result.fixtureCommand, undefined);
  assert.deepEqual(result.audit, first.history[0]);
  assert.deepEqual(result.history, first.history);
  retry.request.ownerDecisionRef = uuid(999);
  reject(retry, "command-conflict");
  const modified = { ...structuredClone(f), history: first.history };
  modified.paymentEvidence.termsVersion = "other-terms";
  reject(modified, "command-conflict");
});
test("terminal revoke works on known historical/deleted target and cannot be reopened", () => {
  const request = fixture({ decision: "REVOKE" });
  request.association.deleted = true;
  request.association.contactCurrent = false;
  request.mapping.enrollmentCurrent = false;
  const firstRevoke = accept(request);
  assert.equal(firstRevoke.fixtureCommand.version, 1);
  assert.equal(firstRevoke.fixtureCommand.decision, "REVOKE");
  reject(
    fixture({ id: 2, version: 2, history: firstRevoke.history }),
    "terminal-revoke",
  );
  const grant = fixture();
  const first = accept(grant);
  const revoked = accept(
    fixture({
      id: 2,
      decision: "REVOKE",
      version: 2,
      history: first.history,
      at: NOW + 1,
    }),
  );
  for (const decision of [
    "GRANT_PAID",
    "GRANT_FREE",
    "GRANT_LEGACY",
    "REVOKE",
  ]) {
    reject(
      fixture({
        id: 3,
        decision,
        version: 3,
        history: revoked.history,
        at: NOW + 2,
      }),
      "terminal-revoke",
    );
  }
  const retry = {
    ...structuredClone(grant),
    history: revoked.history,
    asOfMs: NOW + 2,
  };
  retry.association.deleted = true;
  retry.association.contactCurrent = false;
  assert.equal(construct(retry).kind, "fixture-replayed");
  assert.equal(construct(retry).fixtureCommand, undefined);
});
test("global command, decision and payment proof IDs cannot be reused for another decision or enrollment", () => {
  const f = fixture({ decision: "GRANT_PAID" });
  const first = accept(f);
  const otherBinding = {
    ...binding,
    enrollmentId: cuid("e"),
    crmEnrollmentReference: crm("enrollment", "e"),
  };
  const other = fixture({
    id: 2,
    decision: "GRANT_PAID",
    selectedBinding: otherBinding,
    history: first.history,
  });
  other.request.ownerDecisionRef = f.request.ownerDecisionRef;
  reject(other, "duplicate-reference");
  other.request.ownerDecisionRef = uuid(1002);
  other.paymentEvidence.reference = f.paymentEvidence.reference;
  reject(other, "duplicate-reference");
  other.paymentEvidence.reference = uuid(2002);
  other.request.commandId = f.request.commandId;
  reject(other, "command-conflict");
  other.request.commandId = "crm:access-decision:" + uuid(2);
  accept(other);
  other.association.confirmedAt = iso(NOW - 3500000);
  reject(other, "binding-conflict");
});
test("fixed enrollment and stable cross-system identity cannot be reassigned, remapped, or reused", () => {
  const first = accept(fixture());
  const candidates = [
    { ...binding, cohortId: cuid("z"), crmCohortReference: crm("cohort", "f") },
    {
      ...binding,
      learnerId: cuid("y"),
      crmContactReference: crm("contact", "f"),
    },
    { ...binding, enrollmentId: cuid("e") },
    { ...binding, crmEnrollmentReference: crm("enrollment", "e") },
    {
      ...binding,
      enrollmentId: cuid("e"),
      crmEnrollmentReference: crm("enrollment", "e"),
      crmContactReference: crm("contact", "f"),
    },
    {
      ...binding,
      enrollmentId: cuid("e"),
      crmEnrollmentReference: crm("enrollment", "e"),
      courseId: cuid("z"),
      crmCourseReference: crm("course", "f"),
    },
  ];
  for (const selectedBinding of candidates)
    reject(
      fixture({ id: 2, version: 2, selectedBinding, history: first.history }),
    );
});
test("requires complete intact audit history and strict opaque IDs/wire fields", () => {
  const first = accept(fixture());
  const base = fixture({ id: 2, version: 2, history: first.history });
  reject({ ...base, historyComplete: false }, "incomplete-history");
  const corrupt = structuredClone(base);
  corrupt.history[0].command.version = 2;
  reject(corrupt, "inconsistent-history");
  const duplicate = structuredClone(base);
  duplicate.history.push(duplicate.history[0]);
  reject(duplicate, "inconsistent-history");
  const altered = structuredClone(base);
  altered.history[0].command.learner_id = cuid("x");
  reject(altered, "inconsistent-history");
  for (const patch of [
    { commandId: "crm:access-decision:12" },
    { ownerDecisionRef: "owner@example.test" },
    { decidedAt: "2026-12-27" },
    { version: Number.MAX_SAFE_INTEGER + 1 },
    { student_email: "fixture@example.test" },
  ]) {
    const f = fixture();
    Object.assign(f.request, patch);
    reject(f, "invalid-request");
  }
});
