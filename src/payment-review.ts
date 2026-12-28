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
