import assert from "node:assert/strict";
import { test } from "node:test";
import { assessSyntheticExactAllocation as assess } from "../server/synthetic-paid-allocation.mjs";

// All identifiers, amounts, owner confirmation and hypothetical LIVE provider
// status below are fictional fixtures. No provider, database or credentials.
const NOW = Date.parse("2026-12-27T14:00:00.000Z");
const binding = {
  learnerId: "fixture-learner-a",
  courseId: "fixture-course-a",
  cohortId: "fixture-cohort-a",
  enrollmentId: "fixture-enrollment-a",
  crmContactReference: "crm-contact-" + "a".repeat(32),
  crmCourseReference: "crm:course:a",
  crmCohortReference: "crm:cohort:a",
  crmEnrollmentReference: "crm:enrollment:a",
};
function fixture(
  id = "1",
  {
    paid = 5000,
    gross = 12000,
    discount = 2000,
    installment = "all",
    history = [],
    selectedBinding = binding,
    quote = "crm:tuition:a",
  } = {},
) {
  const discountReference = discount ? "crm:discount:approved-a" : null;
  const tuition = {
    reference: quote,
    termsVersion: "approved:v1",
    binding: { ...selectedBinding },
    kind: "paid",
    verified: true,
    currency: "DZD",
    grossMinor: 12000,
    discountMinor: 2000,
    discountReference: "crm:discount:approved-a",
    requiredMinor: 10000,
  };
  const charge = {
    reference: `crm:installment:${installment}`,
    tuitionReference: quote,
    termsVersion: "approved:v1",
    binding: { ...selectedBinding },
    kind: "TUITION",
    currency: "DZD",
    grossMinor: gross,
    discountMinor: discount,
    discountReference,
  };
  const payment = {
    reference: `fixture-provider:account:payment-${id}`,
    tuitionChargeReference: charge.reference,
    contactReference: selectedBinding.crmContactReference,
    settlementReference: `fixture-provider:account:settlement-${id}`,
    receiptReference: `fixture-provider:account:receipt-${id}`,
    providerEventReference: `fixture-provider:account:event-${id}`,
    sourceKind: "PROVIDER_SETTLEMENT",
    sourceMode: "LIVE",
    status: "CONFIRMED",
    verified: true,
    currency: "DZD",
    recordedCurrency: "DZD",
    grossMinor: paid,
    recordedMinor: paid,
    confirmedAtMs: NOW - 600000,
    refundStatus: "NONE_CONFIRMED",
    refundedMinor: 0,
    financialStatusVerifiedAtMs: NOW - 1000,
    disputeStatus: "NONE_CONFIRMED",
  };
  return {
    scope: "SYNTHETIC_ONLY",
    asOfMs: NOW,
    financialStatusMaxAgeMs: 300000,
    history,
    historyComplete: true,
    owner: {
      verified: true,
      reference: "crm:owner:fixture",
      confirmation: "CONFIRM_EXACT_ALLOCATION",
    },
    binding: { ...selectedBinding },
    bindingVerified: true,
    enrollmentStatus: "ACTIVE",
    tuition,
    charge,
    payment,
    allocation: {
      id: `fixture:allocation:${id}`,
      binding: { ...selectedBinding },
      paymentReference: payment.reference,
      tuitionReference: quote,
      termsVersion: tuition.termsVersion,
      tuitionChargeReference: charge.reference,
      currency: "DZD",
      amountMinor: paid,
    },
  };
}
const review = (input, reason) => {
  const result = assess(input);
  assert.equal(result.kind, "review");
  assert.equal(result.livePaymentEligible, false);
  if (reason) assert.equal(result.reason, reason);
  assert.equal(result.history, undefined);
};

test("current CRM rows, historical enrollment status and manually asserted payment are not authoritative proof", () => {
  review(
    {
      id: 1,
      charge_id: 7,
      amount: 10000,
      method: "Cash",
      reference: "receipt",
      status: "Active",
    },
    "invalid-input",
  );
  for (const kind of [
    "MANUAL_RECEIPT",
    "WORKBOOK_OWNER_VERIFIED",
    "GIFT_CARD",
    "CHECKOUT_STATUS_ONLY",
    "AGGREGATE_PAID",
  ]) {
    const f = fixture();
    f.payment.sourceKind = kind;
    review(f, "unconfirmed-payment");
  }
  const testMode = fixture();
  testMode.payment.sourceMode = "TEST";
  review(testMode, "unconfirmed-payment");
  const capped = fixture();
  capped.payment.recordedMinor = 4000;
  review(capped, "unconfirmed-payment");
  const pending = fixture();
  pending.payment.status = "PENDING";
  review(pending, "unconfirmed-payment");
  const missing = fixture();
  delete missing.payment.providerEventReference;
  review(missing, "unconfirmed-payment");
  const noOwner = fixture();
  noOwner.owner.verified = false;
  review(noOwner, "unverified-owner");
  const noBinding = fixture();
  noBinding.bindingVerified = false;
  review(noBinding, "unverified-binding");
  const transferred = fixture();
  transferred.enrollmentStatus = "TRANSFERRED";
  review(transferred, "unverified-binding");
  const notSynthetic = fixture();
  notSynthetic.scope = "LIVE";
  review(notSynthetic, "invalid-input");
  const extra = fixture();
  extra.email = "person@example.test";
  review(extra, "invalid-input");
});
test("exact approved amount, currency, terms, course, enrollment, contact and explicit full transaction allocation", () => {
  for (const mutate of [
    (f) => (f.tuition.verified = false),
    (f) => (f.tuition.kind = "free"),
    (f) => (f.tuition.requiredMinor = 12000),
    (f) => (f.tuition.discountReference = null),
    (f) => (f.charge.discountReference = "other-discount"),
    (f) => (f.charge.kind = "GIFT_CARD"),
    (f) => (f.charge.termsVersion = "approved:v2"),
    (f) => (f.allocation.termsVersion = "approved:v2"),
    (f) => (f.charge.tuitionReference = "crm:tuition:other"),
    (f) => (f.charge.binding.courseId = "other-course"),
    (f) => (f.allocation.binding.enrollmentId = "other-enrollment"),
    (f) => (f.payment.contactReference = "crm-contact-" + "b".repeat(32)),
    (f) => (f.payment.tuitionChargeReference = "crm:installment:unrelated"),
    (f) => (f.payment.currency = "USD"),
    (f) => (f.payment.recordedCurrency = "EUR"),
    (f) => (f.allocation.currency = "USD"),
    (f) => (f.allocation.amountMinor = 4999),
    (f) => (f.payment.grossMinor = 5000.5),
    (f) => (f.payment.grossMinor = Number.MAX_SAFE_INTEGER + 1),
    (f) => (f.payment.reference = "free-text-receipt"),
    (f) => (f.historyComplete = false),
  ]) {
    const f = fixture();
    mutate(f);
    review(f);
  }
});
test("refund, dispute and stale/future/missing financial verification fail closed including replay", () => {
  const accepted = assess(fixture());
  assert.equal(accepted.kind, "fixture-accepted");
  for (const status of ["UNKNOWN", "PENDING", "PARTIAL", "FULL"]) {
    const f = fixture("1", { history: accepted.history });
    f.payment.refundStatus = status;
    review(f, "refund-review");
  }
  for (const status of ["UNKNOWN", "PENDING", "CONFIRMED"]) {
    const f = fixture();
    f.payment.disputeStatus = status;
    review(f, "refund-review");
  }
  const partial = fixture();
  partial.payment.refundedMinor = 1;
  review(partial, "refund-review");
  const stale = fixture();
  stale.payment.financialStatusVerifiedAtMs = NOW - 300001;
  review(stale, "refund-review");
  const future = fixture();
  future.payment.financialStatusVerifiedAtMs = NOW + 1;
  review(future, "refund-review");
  const before = fixture();
  before.payment.financialStatusVerifiedAtMs = before.payment.confirmedAtMs - 1;
  review(before, "refund-review");
  const notConfirmed = fixture();
  notConfirmed.payment.confirmedAtMs = NOW + 1;
  review(notConfirmed, "unconfirmed-payment");
  const badBound = fixture();
  badBound.financialStatusMaxAgeMs = 300001;
  review(badBound, "invalid-input");
  const edge = fixture();
  edge.payment.financialStatusVerifiedAtMs = NOW - 300000;
  assert.equal(assess(edge).kind, "fixture-accepted");
});
test("multiple exact individual settlements can pay one approved discounted obligation; replay is append-only", () => {
  const initial = fixture("1", { paid: 4000 });
  const first = assess(initial);
  assert.equal(first.kind, "fixture-accepted");
  assert.equal(first.tuitionCoverage, "PARTIAL");
  assert.equal(first.livePaymentEligible, false);
  assert.equal(first.record.provenance, "synthetic");
  const immutableHistory = Object.freeze(
    first.history.map((row) =>
      Object.freeze({ ...row, binding: Object.freeze({ ...row.binding }) }),
    ),
  );
  const before = JSON.stringify(immutableHistory);
  const later = fixture("1", { paid: 4000, history: immutableHistory });
  later.asOfMs = NOW + 1000;
  later.payment.financialStatusVerifiedAtMs = NOW + 1000;
  const replay = assess(later);
  assert.equal(replay.kind, "fixture-replayed");
  assert.deepEqual(replay.record, first.record);
  assert.equal(replay.history.length, 1);
  const second = assess(
    fixture("2", { paid: 6000, history: immutableHistory }),
  );
  assert.equal(second.kind, "fixture-accepted");
  assert.equal(second.tuitionCoverage, "FULL_ARITHMETIC_ONLY");
  assert.equal(second.livePaymentEligible, false);
  assert.equal(second.history.length, 2);
  assert.equal(JSON.stringify(immutableHistory), before);
  assert.equal(
    second.history[0].tuitionChargeReference,
    second.history[1].tuitionChargeReference,
  );
  assert.notEqual(
    second.history[0].settlementReference,
    second.history[1].settlementReference,
  );
  second.history[0].binding.courseId = "mutated";
  assert.equal(immutableHistory[0].binding.courseId, binding.courseId);
  const over = fixture("3", { paid: 6001, history: immutableHistory });
  review(over, "duplicate-or-overallocation");
});
test("split charges share one immutable approved terms version, gross and discount cannot be silently changed", () => {
  const one = assess(
    fixture("1", {
      paid: 5000,
      gross: 6000,
      discount: 1000,
      installment: "split-a",
    }),
  );
  assert.equal(one.tuitionCoverage, "PARTIAL");
  const two = assess(
    fixture("2", {
      paid: 5000,
      gross: 6000,
      discount: 1000,
      installment: "split-b",
      history: one.history,
    }),
  );
  assert.equal(two.tuitionCoverage, "FULL_ARITHMETIC_ONLY");
  assert.equal(two.livePaymentEligible, false);
  const wrongDiscountCoverage = fixture("3", {
    paid: 10000,
    gross: 10000,
    discount: 0,
  });
  review(wrongDiscountCoverage, "duplicate-or-overallocation");
  const overspecified = fixture("2", {
    paid: 5000,
    gross: 7000,
    discount: 1000,
    installment: "split-b",
    history: one.history,
  });
  review(overspecified, "duplicate-or-overallocation");
  const changedTerms = fixture("2", { paid: 1000, history: one.history });
  changedTerms.tuition.termsVersion =
    changedTerms.charge.termsVersion =
    changedTerms.allocation.termsVersion =
      "approved:v2";
  review(changedTerms, "duplicate-or-overallocation");
  const changedQuote = fixture("2", {
    paid: 1000,
    history: one.history,
    quote: "crm:tuition:other",
  });
  review(changedQuote, "duplicate-or-overallocation");
  const changedAmounts = fixture("2", {
    paid: 5000,
    gross: 6000,
    discount: 1000,
    installment: "split-a",
    history: one.history,
  });
  changedAmounts.charge.grossMinor = 6500;
  changedAmounts.charge.discountMinor = 1500;
  review(changedAmounts, "duplicate-or-overallocation");
});
test("global double-proof, ambiguous historic rows, remapping and conflicting duplicate IDs fail closed", () => {
  const first = assess(fixture("1", { paid: 2000 }));
  assert.equal(first.kind, "fixture-accepted");
  for (const ref of [
    "paymentReference",
    "settlementReference",
    "receiptReference",
    "providerEventReference",
  ]) {
    const f = fixture("2", { paid: 2000, history: first.history });
    const paymentKey = ref === "paymentReference" ? "reference" : ref;
    f.payment[paymentKey] = first.record[ref];
    if (ref === "paymentReference")
      f.allocation.paymentReference = f.payment.reference;
    review(f, "duplicate-or-overallocation");
  }
  const crossType = fixture("2", { paid: 2000, history: first.history });
  crossType.payment.receiptReference = first.record.settlementReference;
  review(crossType, "duplicate-or-overallocation");
  const sharedRef = fixture();
  sharedRef.payment.receiptReference = sharedRef.payment.settlementReference;
  review(sharedRef, "duplicate-or-overallocation");
  const conflict = fixture("1", { paid: 1000, history: first.history });
  review(conflict, "conflicting-evidence");
  const arbitrary = fixture("2", {
    history: [{ id: 7, charge_id: 1, amount: 1000, reference: "import" }],
  });
  review(arbitrary, "conflicting-history");
  const duplicateHistory = fixture("2", {
    paid: 2000,
    history: [...first.history, { ...first.record, amountMinor: 2001 }],
  });
  review(duplicateHistory, "conflicting-history");
  const remap = fixture("2", {
    paid: 2000,
    history: first.history,
    selectedBinding: { ...binding, enrollmentId: "other-portal-enrollment" },
    quote: "crm:tuition:other",
    installment: "other",
  });
  review(remap, "duplicate-or-overallocation");
  const crossContact = fixture("2", {
    paid: 2000,
    history: first.history,
    selectedBinding: {
      ...binding,
      learnerId: "different-learner",
      enrollmentId: "different-enrollment",
      crmEnrollmentReference: "crm:enrollment:different",
    },
    quote: "crm:tuition:other",
    installment: "other",
  });
  review(crossContact, "duplicate-or-overallocation");
  const exactDup = fixture("2", {
    paid: 2000,
    history: [...first.history, ...first.history],
  });
  assert.equal(assess(exactDup).history.length, 2);
});
