/**
 * Synthetic-only model for a future owner-reconciled, exact tuition allocation.
 * No routes, database, provider, access or reward effects. Current CRM payment
 * rows lack the independent evidence represented by these fixtures.
 */
const scope = "SYNTHETIC_ONLY";
const currencies = new Set(["DZD", "EUR", "USD", "GBP"]);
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
const recordKeys = [
  "scope",
  "provenance",
  "allocationId",
  "ownerReference",
  "binding",
  "tuitionReference",
  "termsVersion",
  "tuitionChargeReference",
  "paymentReference",
  "settlementReference",
  "receiptReference",
  "providerEventReference",
  "currency",
  "amountMinor",
  "chargeGrossMinor",
  "chargeDiscountMinor",
  "chargeDiscountReference",
  "chargeNetMinor",
  "tuitionGrossMinor",
  "tuitionDiscountMinor",
  "tuitionDiscountReference",
  "requiredMinor",
  "confirmedAtMs",
  "financialStatusVerifiedAtMs",
  "recordedAtMs",
];
const validId = (value) =>
  typeof value === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const namespacedRef = (value) => validId(value) && value.includes(":");
const amount = (value) => Number.isSafeInteger(value) && value >= 0;
const positive = (value) => amount(value) && value > 0;
const validTerms = (gross, discount, reference) =>
  positive(gross) &&
  amount(discount) &&
  discount < gross &&
  (discount ? validId(reference) : reference === null);
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) =>
  object(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const validBinding = (binding) =>
  exact(binding, bindingKeys) &&
  bindingKeys.every((key) => validId(binding[key])) &&
  /^crm-contact-[a-f0-9]{32}$/.test(binding.crmContactReference);
const sameBinding = (a, b) =>
  validBinding(a) &&
  validBinding(b) &&
  bindingKeys.every((key) => a[key] === b[key]);
const sameRecord = (a, b, replay = false) =>
  recordKeys.every((key) =>
    key === "binding"
      ? sameBinding(a.binding, b.binding)
      : replay && ["recordedAtMs", "financialStatusVerifiedAtMs"].includes(key)
        ? true
        : a[key] === b[key],
  );
const reject = (reason) => ({
  kind: "review",
  reason,
  livePaymentEligible: false,
});

function validRecord(row) {
  return (
    exact(row, recordKeys) &&
    row.scope === scope &&
    row.provenance === "synthetic" &&
    validBinding(row.binding) &&
    [
      row.allocationId,
      row.ownerReference,
      row.tuitionReference,
      row.termsVersion,
      row.tuitionChargeReference,
    ].every(validId) &&
    [
      row.paymentReference,
      row.settlementReference,
      row.receiptReference,
      row.providerEventReference,
    ].every(namespacedRef) &&
    currencies.has(row.currency) &&
    positive(row.amountMinor) &&
    validTerms(
      row.chargeGrossMinor,
      row.chargeDiscountMinor,
      row.chargeDiscountReference,
    ) &&
    validTerms(
      row.tuitionGrossMinor,
      row.tuitionDiscountMinor,
      row.tuitionDiscountReference,
    ) &&
    row.chargeGrossMinor <= row.tuitionGrossMinor &&
    row.chargeDiscountMinor <= row.tuitionDiscountMinor &&
    (!row.chargeDiscountMinor ||
      row.chargeDiscountReference === row.tuitionDiscountReference) &&
    row.chargeNetMinor === row.chargeGrossMinor - row.chargeDiscountMinor &&
    row.requiredMinor === row.tuitionGrossMinor - row.tuitionDiscountMinor &&
    row.amountMinor <= row.chargeNetMinor &&
    row.chargeNetMinor <= row.requiredMinor &&
    amount(row.confirmedAtMs) &&
    amount(row.financialStatusVerifiedAtMs) &&
    amount(row.recordedAtMs) &&
    row.financialStatusVerifiedAtMs >= row.confirmedAtMs &&
    row.recordedAtMs >= row.financialStatusVerifiedAtMs &&
    row.recordedAtMs - row.financialStatusVerifiedAtMs <= 300000
  );
}
const sameTerms = (a, b) =>
  sameBinding(a.binding, b.binding) &&
  a.currency === b.currency &&
  a.tuitionReference === b.tuitionReference &&
  a.termsVersion === b.termsVersion &&
  a.requiredMinor === b.requiredMinor &&
  a.tuitionGrossMinor === b.tuitionGrossMinor &&
  a.tuitionDiscountMinor === b.tuitionDiscountMinor &&
  a.tuitionDiscountReference === b.tuitionDiscountReference;
const sameCharge = (a, b) =>
  sameTerms(a, b) &&
  a.chargeGrossMinor === b.chargeGrossMinor &&
  a.chargeDiscountMinor === b.chargeDiscountMinor &&
  a.chargeDiscountReference === b.chargeDiscountReference;

// A complete synthetic history is required, including allocations for other
// enrollments/payments. Check each payment, settlement, receipt and event once;
// an invoice/tuition charge may legitimately receive several distinct payments.
function indexHistory(history, asOfMs) {
  const entries = [];
  const allocations = new Map(),
    financialReferences = new Set();
  const charges = new Map(),
    tuition = new Map(),
    portalEnrollments = new Map(),
    crmEnrollments = new Map(),
    learners = new Map(),
    contacts = new Map();
  for (const row of history) {
    if (!validRecord(row) || row.recordedAtMs > asOfMs) return null;
    const existing = allocations.get(row.allocationId);
    if (existing) {
      if (!sameRecord(existing, row)) return null;
      continue;
    }
    const references = [
      row.paymentReference,
      row.settlementReference,
      row.receiptReference,
      row.providerEventReference,
    ];
    if (
      new Set(references).size !== references.length ||
      references.some((ref) => financialReferences.has(ref))
    )
      return null;
    const charge = charges.get(row.tuitionChargeReference),
      quote = tuition.get(row.tuitionReference);
    const portalEnrollment = portalEnrollments.get(row.binding.enrollmentId),
      crmEnrollment = crmEnrollments.get(row.binding.crmEnrollmentReference);
    const contact = learners.get(row.binding.learnerId),
      learner = contacts.get(row.binding.crmContactReference);
    if (
      (charge && !sameCharge(charge.row, row)) ||
      (quote && !sameTerms(quote.row, row)) ||
      (portalEnrollment && !sameTerms(portalEnrollment, row)) ||
      (crmEnrollment && !sameTerms(crmEnrollment, row)) ||
      (contact && contact !== row.binding.crmContactReference) ||
      (learner && learner !== row.binding.learnerId)
    )
      return null;
    const chargeTotal = (charge?.total ?? 0n) + BigInt(row.amountMinor);
    const tuitionTotal = (quote?.total ?? 0n) + BigInt(row.amountMinor);
    const obligationGross =
      (quote?.obligationGross ?? 0n) +
      (charge ? 0n : BigInt(row.chargeGrossMinor));
    const obligationDiscount =
      (quote?.obligationDiscount ?? 0n) +
      (charge ? 0n : BigInt(row.chargeDiscountMinor));
    if (
      chargeTotal > BigInt(row.chargeNetMinor) ||
      tuitionTotal > BigInt(row.requiredMinor) ||
      obligationGross > BigInt(row.tuitionGrossMinor) ||
      obligationDiscount > BigInt(row.tuitionDiscountMinor) ||
      obligationGross - obligationDiscount > BigInt(row.requiredMinor) ||
      (tuitionTotal === BigInt(row.requiredMinor) &&
        (obligationGross !== BigInt(row.tuitionGrossMinor) ||
          obligationDiscount !== BigInt(row.tuitionDiscountMinor)))
    )
      return null;
    allocations.set(row.allocationId, row);
    for (const reference of references) financialReferences.add(reference);
    charges.set(row.tuitionChargeReference, { row, total: chargeTotal });
    tuition.set(row.tuitionReference, {
      row,
      total: tuitionTotal,
      obligationGross,
      obligationDiscount,
    });
    portalEnrollments.set(row.binding.enrollmentId, row);
    crmEnrollments.set(row.binding.crmEnrollmentReference, row);
    learners.set(row.binding.learnerId, row.binding.crmContactReference);
    contacts.set(row.binding.crmContactReference, row.binding.learnerId);
    entries.push(row);
  }
  return { entries, allocations, tuition };
}

/**
 * Assess one fully allocated hypothetical payment. An accepted result is a
 * synthetic allocation record, never payment/attendance eligibility. The
 * supplied prior evidence is append-only; current proof and refund status are
 * checked again before an idempotent replay. Owner and provider claims here are
 * fixture facts, not authentication. A runtime adapter must independently verify
 * them, enumerate complete persisted evidence and transact the unique writes.
 */
export function assessSyntheticExactAllocation(input) {
  if (
    !exact(input, [
      "scope",
      "asOfMs",
      "financialStatusMaxAgeMs",
      "history",
      "historyComplete",
      "owner",
      "binding",
      "bindingVerified",
      "enrollmentStatus",
      "tuition",
      "charge",
      "payment",
      "allocation",
    ]) ||
    input.scope !== scope ||
    !amount(input.asOfMs) ||
    !positive(input.financialStatusMaxAgeMs) ||
    input.financialStatusMaxAgeMs > 300000 ||
    !Array.isArray(input.history) ||
    input.history.length > 10000
  )
    return reject("invalid-input");
  const { owner, binding, tuition, charge, payment, allocation, asOfMs } =
    input;
  if (
    !exact(owner, ["verified", "reference", "confirmation"]) ||
    owner.verified !== true ||
    !validId(owner.reference) ||
    owner.confirmation !== "CONFIRM_EXACT_ALLOCATION"
  )
    return reject("unverified-owner");
  if (
    input.bindingVerified !== true ||
    !validBinding(binding) ||
    !["ACTIVE", "COMPLETED"].includes(input.enrollmentStatus)
  )
    return reject("unverified-binding");
  if (
    !exact(tuition, [
      "reference",
      "termsVersion",
      "binding",
      "kind",
      "verified",
      "currency",
      "grossMinor",
      "discountMinor",
      "discountReference",
      "requiredMinor",
    ]) ||
    !validId(tuition.reference) ||
    !validId(tuition.termsVersion) ||
    !sameBinding(tuition.binding, binding) ||
    tuition.kind !== "paid" ||
    tuition.verified !== true ||
    !currencies.has(tuition.currency) ||
    !positive(tuition.grossMinor) ||
    !amount(tuition.discountMinor) ||
    tuition.discountMinor >= tuition.grossMinor ||
    !positive(tuition.requiredMinor) ||
    tuition.requiredMinor !== tuition.grossMinor - tuition.discountMinor ||
    (tuition.discountMinor > 0
      ? !validId(tuition.discountReference)
      : tuition.discountReference !== null)
  )
    return reject("unverified-tuition");
  if (
    !exact(charge, [
      "reference",
      "tuitionReference",
      "termsVersion",
      "binding",
      "kind",
      "currency",
      "grossMinor",
      "discountMinor",
      "discountReference",
    ]) ||
    !validId(charge.reference) ||
    charge.tuitionReference !== tuition.reference ||
    charge.termsVersion !== tuition.termsVersion ||
    !sameBinding(charge.binding, binding) ||
    charge.kind !== "TUITION" ||
    charge.currency !== tuition.currency ||
    !positive(charge.grossMinor) ||
    !amount(charge.discountMinor) ||
    charge.discountMinor >= charge.grossMinor ||
    charge.grossMinor > tuition.grossMinor ||
    charge.discountMinor > tuition.discountMinor ||
    charge.grossMinor - charge.discountMinor > tuition.requiredMinor ||
    (charge.discountMinor > 0
      ? charge.discountReference !== tuition.discountReference
      : charge.discountReference !== null)
  )
    return reject("conflicting-evidence");
  if (
    !exact(payment, [
      "reference",
      "tuitionChargeReference",
      "contactReference",
      "settlementReference",
      "receiptReference",
      "providerEventReference",
      "sourceKind",
      "sourceMode",
      "status",
      "verified",
      "currency",
      "recordedCurrency",
      "grossMinor",
      "recordedMinor",
      "confirmedAtMs",
      "refundStatus",
      "refundedMinor",
      "financialStatusVerifiedAtMs",
      "disputeStatus",
    ]) ||
    ![
      payment.reference,
      payment.settlementReference,
      payment.receiptReference,
      payment.providerEventReference,
    ].every(namespacedRef) ||
    payment.sourceKind !== "PROVIDER_SETTLEMENT" ||
    payment.sourceMode !== "LIVE" ||
    payment.verified !== true ||
    payment.status !== "CONFIRMED" ||
    !positive(payment.grossMinor) ||
    !positive(payment.recordedMinor) ||
    payment.grossMinor !== payment.recordedMinor ||
    payment.currency !== charge.currency ||
    payment.recordedCurrency !== payment.currency ||
    payment.tuitionChargeReference !== charge.reference ||
    payment.contactReference !== binding.crmContactReference ||
    !amount(payment.confirmedAtMs) ||
    payment.confirmedAtMs > asOfMs
  )
    return reject("unconfirmed-payment");
  // The trusted financial snapshot must be fresh at the assessment instant;
  // the proposed maximum is five minutes (same ceiling as the Portal helper).
  // A missing CRM refund row is never evidence of a current zero refund.
  if (
    payment.refundStatus !== "NONE_CONFIRMED" ||
    payment.refundedMinor !== 0 ||
    !amount(payment.financialStatusVerifiedAtMs) ||
    payment.financialStatusVerifiedAtMs < payment.confirmedAtMs ||
    payment.financialStatusVerifiedAtMs > asOfMs ||
    asOfMs - payment.financialStatusVerifiedAtMs >
      input.financialStatusMaxAgeMs ||
    payment.disputeStatus !== "NONE_CONFIRMED"
  )
    return reject("refund-review");
  if (
    !exact(allocation, [
      "id",
      "binding",
      "paymentReference",
      "tuitionReference",
      "termsVersion",
      "tuitionChargeReference",
      "currency",
      "amountMinor",
    ]) ||
    !validId(allocation.id) ||
    !sameBinding(allocation.binding, binding) ||
    allocation.paymentReference !== payment.reference ||
    allocation.tuitionReference !== tuition.reference ||
    allocation.termsVersion !== tuition.termsVersion ||
    allocation.tuitionChargeReference !== charge.reference ||
    allocation.currency !== payment.currency ||
    allocation.amountMinor !== payment.grossMinor
  )
    return reject("conflicting-evidence");
  if (input.historyComplete !== true) return reject("incomplete-history");
  const candidate = {
    scope,
    provenance: "synthetic",
    allocationId: allocation.id,
    ownerReference: owner.reference,
    binding: { ...binding },
    tuitionReference: tuition.reference,
    termsVersion: tuition.termsVersion,
    tuitionChargeReference: charge.reference,
    paymentReference: payment.reference,
    settlementReference: payment.settlementReference,
    receiptReference: payment.receiptReference,
    providerEventReference: payment.providerEventReference,
    currency: payment.currency,
    amountMinor: allocation.amountMinor,
    chargeGrossMinor: charge.grossMinor,
    chargeDiscountMinor: charge.discountMinor,
    chargeDiscountReference: charge.discountReference,
    chargeNetMinor: charge.grossMinor - charge.discountMinor,
    tuitionGrossMinor: tuition.grossMinor,
    tuitionDiscountMinor: tuition.discountMinor,
    tuitionDiscountReference: tuition.discountReference,
    requiredMinor: tuition.requiredMinor,
    confirmedAtMs: payment.confirmedAtMs,
    financialStatusVerifiedAtMs: payment.financialStatusVerifiedAtMs,
    recordedAtMs: asOfMs,
  };
  const previous = indexHistory(input.history, asOfMs);
  if (!previous) return reject("conflicting-history");
  const replay = previous.allocations.get(candidate.allocationId);
  if (replay && !sameRecord(replay, candidate, true))
    return reject("conflicting-evidence");
  const next = replay
    ? previous
    : indexHistory([...previous.entries, candidate], asOfMs);
  if (!next) return reject("duplicate-or-overallocation");
  const record = replay || candidate;
  const total = next.tuition.get(tuition.reference).total;
  // This is arithmetic only. Prior payments have not been independently
  // reverified against a provider here, so even exact coverage is not eligibility.
  return {
    kind: replay ? "fixture-replayed" : "fixture-accepted",
    livePaymentEligible: false,
    tuitionCoverage:
      total === BigInt(tuition.requiredMinor)
        ? "FULL_ARITHMETIC_ONLY"
        : "PARTIAL",
    record: { ...record, binding: { ...record.binding } },
    history: next.entries.map((entry) => ({
      ...entry,
      binding: { ...entry.binding },
    })),
  };
}
