type ReviewRegistration = {
  learner_id: string;
  reviewed_at: string | null;
  association?: { contact_reference: string; contact_id: number | null };
};
type ContactSnapshot = { id: number; created_at?: unknown };
type ReviewSelection = {
  learner_id: string;
  contact_reference: string;
  contact_id: number;
  contact_created_at: string;
};

// The current server result and local accounting snapshot must identify the
// same immutable association. A reused numeric row ID is not a match.
export function paymentReviewContact(
  record: ReviewRegistration,
  selection: unknown,
  contacts: readonly ContactSnapshot[],
): number | null {
  if (
    !record.reviewed_at ||
    !record.association ||
    record.association.contact_id === null ||
    !selection ||
    typeof selection !== "object"
  )
    return null;
  const value = selection as Partial<ReviewSelection>;
  const id = value.contact_id;
  if (
    value.learner_id !== record.learner_id ||
    value.contact_reference !== record.association.contact_reference ||
    id !== record.association.contact_id ||
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    typeof value.contact_created_at !== "string"
  )
    return null;
  return contacts.some(
    (contact) => contact.id === id && contact.created_at === value.contact_created_at,
  ) ? id : null;
}

type LocalRow = {
  id: unknown;
  contact_id?: unknown;
  enrollment_id?: unknown;
  cohort_id?: unknown;
  program_id?: unknown;
  charge_id?: unknown;
  name?: unknown;
};
type LocalAccountingSnapshot = {
  charges: readonly LocalRow[];
  enrollments: readonly LocalRow[];
  cohorts: readonly LocalRow[];
  programs: readonly LocalRow[];
  payments: readonly LocalRow[];
};
const positiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
function exactRow(rows: readonly LocalRow[], id: unknown): LocalRow | null {
  if (!positiveId(id)) return null;
  const matches = rows.filter((row) => row.id === id);
  return matches.length === 1 ? matches[0]! : null;
}
const localName = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : null;

// Accounting references from the existing authorized local snapshot only.
// Never guess identity from a title, amount, balance or another contact's row.
export function localPaymentReviewContext(
  contactId: number,
  chargeId: number,
  data: LocalAccountingSnapshot,
) {
  const charge = exactRow(data.charges, chargeId);
  if (!positiveId(contactId) || !charge || charge.contact_id !== contactId)
    return null;
  const paymentRows = data.payments.filter((row) => row.charge_id === chargeId);
  const paymentIds = paymentRows.flatMap((row) =>
    positiveId(row.id) &&
    row.contact_id === contactId &&
    exactRow(data.payments, row.id)
      ? [row.id]
      : [],
  );
  const base = {
    chargeId,
    paymentIds,
    paymentsAmbiguous: paymentIds.length !== paymentRows.length,
  };
  if (charge.enrollment_id === null)
    return { ...base, kind: "unlinked" as const };
  const enrollment = exactRow(data.enrollments, charge.enrollment_id);
  if (
    !enrollment ||
    enrollment.contact_id !== contactId ||
    !positiveId(enrollment.id)
  )
    return { ...base, kind: "ambiguous" as const };
  const cohort = exactRow(data.cohorts, enrollment.cohort_id);
  const program = cohort && exactRow(data.programs, cohort.program_id);
  if (!cohort || !program || !positiveId(cohort.id) || !positiveId(program.id))
    return { ...base, kind: "ambiguous" as const };
  return {
    ...base,
    kind: "linked" as const,
    enrollmentId: enrollment.id,
    cohortId: cohort.id,
    cohortName: localName(cohort.name),
    programId: program.id,
    programName: localName(program.name),
  };
}
