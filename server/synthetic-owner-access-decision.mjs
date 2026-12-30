/**
 * Pure synthetic owner-approval / access-command contract v1.
 * No runtime authentication, database, network, grant, or Coins side effects.
 * An accepted fixture is not authorization to dispatch the modeled payload.
 */
import { isDeepStrictEqual } from "node:util";

const scope = "SYNTHETIC_ONLY";
const wireScope = "ACCOUNT_ADMINISTRATION_ONLY";
const decisions = new Set([
  "GRANT_PAID",
  "GRANT_FREE",
  "GRANT_LEGACY",
  "REVOKE",
]);
const uuid = (v) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    v,
  );
const commandId = (v) =>
  typeof v === "string" &&
  v.startsWith("crm:access-decision:") &&
  uuid(v.slice("crm:access-decision:".length));
const cuid = (v) => typeof v === "string" && /^c[a-z0-9]{24}$/.test(v);
const crmReference = (v, type) =>
  typeof v === "string" && new RegExp(`^crm-${type}-[a-f0-9]{32}$`).test(v);
const opaque = (v) =>
  typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const iso = (v) =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString() === v;
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const exact = (v, keys) =>
  v !== null &&
  typeof v === "object" &&
  (Object.getPrototypeOf(v) === Object.prototype ||
    Object.getPrototypeOf(v) === null) &&
  Reflect.ownKeys(v).length === keys.length &&
  keys.every((key) => Object.hasOwn(v, key));
const booleans = (...v) => v.every((value) => typeof value === "boolean");

const bindingKeys = [
  "learnerId",
  "courseId",
  "cohortId",
  "enrollmentId",
  "crmContactReference",
  "crmCourseReference",
  "crmCohortReference",
  "crmEnrollmentReference",
];
const validBinding = (binding) =>
  exact(binding, bindingKeys) &&
  [
    binding.learnerId,
    binding.courseId,
    binding.cohortId,
    binding.enrollmentId,
  ].every(cuid) &&
  new Set([
    binding.learnerId,
    binding.courseId,
    binding.cohortId,
    binding.enrollmentId,
  ]).size === 4 &&
  crmReference(binding.crmContactReference, "contact") &&
  crmReference(binding.crmCourseReference, "course") &&
  crmReference(binding.crmCohortReference, "cohort") &&
  crmReference(binding.crmEnrollmentReference, "enrollment");
const sameBinding = (a, b) =>
  validBinding(a) &&
  validBinding(b) &&
  bindingKeys.every((key) => a[key] === b[key]);
const requestKeys = [
  "commandId",
  "ownerDecisionRef",
  "decision",
  "version",
  "decidedAt",
  "binding",
  "confirmation",
];
const wireKeys = [
  "contract_version",
  "command_id",
  "scope",
  "learner_id",
  "enrollment_ref",
  "course_ref",
  "cohort_ref",
  "decision",
  "version",
  "decided_at",
  "owner_decision_ref",
];

export function isOwnerAccessCommandV1Fixture(command) {
  const keys =
    command?.decision === "GRANT_PAID"
      ? [...wireKeys, "evidence_ref"]
      : wireKeys;
  return (
    exact(command, keys) &&
    command.contract_version === 1 &&
    command.scope === wireScope &&
    commandId(command.command_id) &&
    uuid(command.owner_decision_ref) &&
    decisions.has(command.decision) &&
    positive(command.version) &&
    iso(command.decided_at) &&
    [
      command.learner_id,
      command.enrollment_ref,
      command.course_ref,
      command.cohort_ref,
    ].every(cuid) &&
    new Set([
      command.learner_id,
      command.enrollment_ref,
      command.course_ref,
      command.cohort_ref,
    ]).size === 4 &&
    (command.decision !== "GRANT_PAID" || uuid(command.evidence_ref))
  );
}
const validRequest = (request, asOfMs) =>
  exact(request, requestKeys) &&
  commandId(request.commandId) &&
  uuid(request.ownerDecisionRef) &&
  decisions.has(request.decision) &&
  positive(request.version) &&
  iso(request.decidedAt) &&
  Date.parse(request.decidedAt) <= asOfMs &&
  validBinding(request.binding) &&
  request.confirmation === "CONFIRM_EXACT_ACCESS_DECISION";
const ownerVerified = (owner) =>
  exact(owner, [
    "role",
    "actorId",
    "configuredOwnerId",
    "boundOwnerId",
    "active",
  ]) &&
  owner.role === "admin" &&
  owner.active === true &&
  positive(owner.actorId) &&
  owner.configuredOwnerId === owner.actorId &&
  owner.boundOwnerId === owner.actorId;

function confirmedAssociation(association, ownerId, binding, decidedAt) {
  return (
    exact(association, [
      "learnerId",
      "crmContactReference",
      "confirmedBy",
      "confirmedAt",
      "everReviewed",
      "registered",
      "deleted",
      "contactCurrent",
    ]) &&
    association.learnerId === binding.learnerId &&
    association.crmContactReference === binding.crmContactReference &&
    association.confirmedBy === ownerId &&
    iso(association.confirmedAt) &&
    Date.parse(association.confirmedAt) <= Date.parse(decidedAt) &&
    association.everReviewed === true &&
    association.registered === true &&
    booleans(association.deleted, association.contactCurrent)
  );
}
function confirmedMapping(
  mapping,
  ownerId,
  binding,
  associationConfirmedAt,
  decidedAt,
) {
  return (
    exact(mapping, [
      "status",
      "confirmedBy",
      "confirmedAt",
      "binding",
      "enrollmentCurrent",
    ]) &&
    mapping.status === "OWNER_CONFIRMED" &&
    mapping.confirmedBy === ownerId &&
    sameBinding(binding, mapping.binding) &&
    iso(mapping.confirmedAt) &&
    Date.parse(mapping.confirmedAt) >= Date.parse(associationConfirmedAt) &&
    Date.parse(mapping.confirmedAt) <= Date.parse(decidedAt) &&
    booleans(mapping.enrollmentCurrent)
  );
}

// Separate, hypothetical independently reconciled payment authority fixture.
// The previous arithmetic-only allocation model is deliberately insufficient.
const evidenceKeys = [
  "scope",
  "provenance",
  "reference",
  "binding",
  "tuitionObligationReference",
  "termsVersion",
  "status",
  "financialStatus",
  "verifiedAt",
];
function validPaymentEvidence(evidence, binding, atMs) {
  return (
    exact(evidence, evidenceKeys) &&
    evidence.scope === scope &&
    evidence.provenance === "SYNTHETIC_INDEPENDENT_ATTESTATION" &&
    uuid(evidence.reference) &&
    sameBinding(evidence.binding, binding) &&
    opaque(evidence.tuitionObligationReference) &&
    opaque(evidence.termsVersion) &&
    evidence.status === "FULLY_RECONCILED" &&
    evidence.financialStatus === "NO_REFUND_OR_DISPUTE_CONFIRMED" &&
    iso(evidence.verifiedAt) &&
    Date.parse(evidence.verifiedAt) <= atMs &&
    atMs - Date.parse(evidence.verifiedAt) <= 300000
  );
}
function makeCommand(request, evidence) {
  const b = request.binding;
  return {
    contract_version: 1,
    command_id: request.commandId,
    scope: wireScope,
    learner_id: b.learnerId,
    enrollment_ref: b.enrollmentId,
    course_ref: b.courseId,
    cohort_ref: b.cohortId,
    decision: request.decision,
    version: request.version,
    decided_at: request.decidedAt,
    owner_decision_ref: request.ownerDecisionRef,
    ...(request.decision === "GRANT_PAID"
      ? { evidence_ref: evidence.reference }
      : {}),
  };
}
const auditKeys = [
  "scope",
  "provenance",
  "ownerId",
  "associationConfirmedAt",
  "mappingConfirmedAt",
  "binding",
  "command",
  "paymentEvidence",
];
function validAudit(row, ownerId, asOfMs) {
  if (
    !exact(row, auditKeys) ||
    row.scope !== scope ||
    row.provenance !== "synthetic" ||
    row.ownerId !== ownerId ||
    !validBinding(row.binding) ||
    !isOwnerAccessCommandV1Fixture(row.command) ||
    !iso(row.associationConfirmedAt) ||
    !iso(row.mappingConfirmedAt)
  )
    return false;
  const { command: c, binding: b } = row;
  const decidedAtMs = Date.parse(c.decided_at);
  return (
    Date.parse(row.associationConfirmedAt) <=
      Date.parse(row.mappingConfirmedAt) &&
    Date.parse(row.mappingConfirmedAt) <= decidedAtMs &&
    decidedAtMs <= asOfMs &&
    c.learner_id === b.learnerId &&
    c.enrollment_ref === b.enrollmentId &&
    c.course_ref === b.courseId &&
    c.cohort_ref === b.cohortId &&
    (c.decision === "GRANT_PAID"
      ? validPaymentEvidence(row.paymentEvidence, b, decidedAtMs) &&
        c.evidence_ref === row.paymentEvidence.reference
      : row.paymentEvidence === null)
  );
}

function indexHistory(history, ownerId, asOfMs) {
  const seen = {
    commands: new Map(),
    ownerDecisions: new Set(),
    evidenceReferences: new Set(),
    streams: new Map(),
    crmToPortal: new Map(),
    portalToCrm: new Map(),
    cohortCourse: new Map(),
    associationTimes: new Map(),
  };
  for (const row of history) {
    if (!validAudit(row, ownerId, asOfMs) || indexNext(seen, row)) return null;
  }
  return seen;
}
// Structural fixture history check for offline receipt readers; never proves
// actual owner identity, financial authority, or external delivery.
export function isSyntheticOwnerAccessAuditHistory(history) {
  if (!Array.isArray(history)) return false;
  if (!history.length) return true;
  const ownerId = history[0]?.ownerId;
  return (
    positive(ownerId) &&
    indexHistory(history, ownerId, Number.MAX_SAFE_INTEGER) !== null
  );
}

function indexNext(seen, row) {
  const { command: c, binding: b } = row;
  if (seen.commands.has(c.command_id)) return "command-conflict";
  if (
    seen.ownerDecisions.has(c.owner_decision_ref) ||
    (c.decision === "GRANT_PAID" && seen.evidenceReferences.has(c.evidence_ref))
  )
    return "duplicate-reference";

  const prior = seen.streams.get(c.enrollment_ref);
  if (prior) {
    if (
      !sameBinding(prior.binding, b) ||
      prior.associationConfirmedAt !== row.associationConfirmedAt ||
      prior.mappingConfirmedAt !== row.mappingConfirmedAt
    )
      return "binding-conflict";
    if (prior.command.decision === "REVOKE") return "terminal-revoke";
    if (Date.parse(c.decided_at) < Date.parse(prior.command.decided_at))
      return "timestamp-conflict";
  }
  if (c.version !== (prior ? prior.command.version + 1 : 1))
    return "version-conflict";

  // Bidirectional opaque identity mapping across every enrollment, plus fixed
  // cohort -> course. Another enrollment of the same learner is allowed.
  const mappings = [
    [b.crmContactReference, b.learnerId],
    [b.crmCourseReference, b.courseId],
    [b.crmCohortReference, b.cohortId],
    [b.crmEnrollmentReference, b.enrollmentId],
  ];
  for (const [crm, portal] of mappings) {
    if (
      (seen.crmToPortal.has(crm) && seen.crmToPortal.get(crm) !== portal) ||
      (seen.portalToCrm.has(portal) && seen.portalToCrm.get(portal) !== crm)
    )
      return "binding-conflict";
  }
  if (
    seen.cohortCourse.has(b.cohortId) &&
    seen.cohortCourse.get(b.cohortId) !== b.courseId
  )
    return "binding-conflict";
  if (
    seen.associationTimes.has(b.learnerId) &&
    seen.associationTimes.get(b.learnerId) !== row.associationConfirmedAt
  )
    return "binding-conflict";

  for (const [crm, portal] of mappings) {
    seen.crmToPortal.set(crm, portal);
    seen.portalToCrm.set(portal, crm);
  }
  seen.cohortCourse.set(b.cohortId, b.courseId);
  seen.associationTimes.set(b.learnerId, row.associationConfirmedAt);
  seen.streams.set(c.enrollment_ref, row);
  seen.commands.set(c.command_id, row);
  seen.ownerDecisions.add(c.owner_decision_ref);
  if (c.decision === "GRANT_PAID") seen.evidenceReferences.add(c.evidence_ref);
  return null;
}
const inert = { liveDispatchEligible: false, liveAccessGranted: false };
const review = (reason) => ({ kind: "review", reason, ...inert });

export function constructSyntheticOwnerAccessDecision(input) {
  const keys = [
    "scope",
    "asOfMs",
    "historyComplete",
    "history",
    "owner",
    "association",
    "mapping",
    "request",
    "paymentEvidence",
  ];
  if (
    !exact(input, keys) ||
    input.scope !== scope ||
    !positive(input.asOfMs) ||
    !Array.isArray(input.history)
  )
    return review("invalid-input");
  if (input.historyComplete !== true) return review("incomplete-history");
  if (!ownerVerified(input.owner)) return review("unverified-owner");
  const { request, association, mapping, owner, paymentEvidence, asOfMs } =
    input;
  if (!validRequest(request, asOfMs)) return review("invalid-request");
  if (
    !confirmedAssociation(
      association,
      owner.actorId,
      request.binding,
      request.decidedAt,
    )
  )
    return review("unconfirmed-association");
  if (
    !confirmedMapping(
      mapping,
      owner.actorId,
      request.binding,
      association.confirmedAt,
      request.decidedAt,
    )
  )
    return review("unconfirmed-mapping");

  const seen = indexHistory(input.history, owner.actorId, asOfMs);
  if (!seen) return review("inconsistent-history");
  if (request.decision === "GRANT_PAID") {
    if (
      !validPaymentEvidence(
        paymentEvidence,
        request.binding,
        Date.parse(request.decidedAt),
      )
    )
      return review("unverified-payment-evidence");
  } else if (paymentEvidence !== null)
    return review("unexpected-payment-evidence");

  const command = makeCommand(request, paymentEvidence);
  if (!isOwnerAccessCommandV1Fixture(command)) return review("invalid-command");
  const audit = {
    scope,
    provenance: "synthetic",
    ownerId: owner.actorId,
    associationConfirmedAt: association.confirmedAt,
    mappingConfirmedAt: mapping.confirmedAt,
    binding: { ...request.binding },
    command,
    paymentEvidence: structuredClone(paymentEvidence),
  };
  const existing = seen.commands.get(command.command_id);
  if (existing) {
    // Exact historic replay is receipt-only, even if an association is now
    // deleted, evidence expired, or a later revoke ended this enrollment.
    if (!isDeepStrictEqual(existing, audit)) return review("command-conflict");
    return {
      kind: "fixture-replayed",
      ...inert,
      audit: structuredClone(existing),
      history: structuredClone(input.history),
    };
  }

  if (request.decision !== "REVOKE") {
    if (
      association.deleted ||
      !association.contactCurrent ||
      !mapping.enrollmentCurrent
    )
      return review("inactive-binding");
    if (
      request.decision === "GRANT_PAID" &&
      !validPaymentEvidence(paymentEvidence, request.binding, asOfMs)
    )
      return review("unverified-payment-evidence");
  }
  const problem = indexNext(seen, audit);
  if (problem) return review(problem);
  return {
    kind: "fixture-accepted",
    ...inert,
    fixtureCommand: structuredClone(command),
    audit: structuredClone(audit),
    history: [...structuredClone(input.history), structuredClone(audit)],
  };
}
